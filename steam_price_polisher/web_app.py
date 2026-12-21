"""Same-origin WSGI web app with bounded, private, cancellable analysis jobs.

One analysis worker shares the Steam pacing gate. Deploy with one WSGI process;
job state is in memory and expires after one hour. Regional price cache persists.
"""
from __future__ import annotations

from html import escape
import json
import os
import re
from copy import deepcopy
from pathlib import Path
from urllib.parse import urlsplit

from .analysis import WISHLIST_ORDERS
from .configuration import ComparisonConfig, MAX_COMPARISONS, STOREFRONTS
from .http_client import HttpClientError, UrllibJsonHttpClient, NETWORK_ACCESS_MESSAGE, is_network_access_denied
from .job_polling import poll_job
from .job_runner import InputError
from .jobs import BusyError, JobManager
from .request_policy import RetryingJsonHttpClient, RetryPolicy
from .version import __version__
from .creators import (CREATORS, FEATURED_CREATORS, featured_by_role,
                       validate_selector, validate_search_query, selector_id)
from .organization_urls import OrganizationHttpClient
from .event_log import configure_event_logging, runtime_data_directory

# TODO: Enable only after authenticated owned-library live QA is complete.
OWNED_LIBRARY_ENABLED = False
ASSETS = {"/": ("index.html", "text/html; charset=utf-8"),
          "/money.js": ("money.js", "text/javascript; charset=utf-8"),
          "/app.js": ("app.js", "text/javascript; charset=utf-8"),
          "/app.css": ("app.css", "text/css; charset=utf-8"),
          "/favicon.svg": ("favicon.svg", "image/svg+xml"),
          "/creators.js": ("creators.js", "text/javascript; charset=utf-8"),
          "/library.js": ("library.js", "text/javascript; charset=utf-8"),
          "/games.js": ("games.js", "text/javascript; charset=utf-8"),
          "/steam-logo.svg": ("steam-logo.svg", "image/svg+xml"),
          "/flags.svg": ("flags.svg", "image/svg+xml")}


def validate_request(payload):
    required = {"identifier", "regions"}
    allowed = {*required, "home", "order", "offer_basis", "excluded_app_ids", "app_ids", "added_app_ids"}
    if not isinstance(payload, dict) or not required <= set(payload) <= allowed:
        raise InputError("Supply a Steam profile and comparison regions.")
    raw = payload["identifier"]
    if not isinstance(raw, str) or not 1 <= len(raw.strip()) <= 200:
        raise InputError("Enter a SteamID64 or a Steam profile URL.")
    identifier = raw.strip()
    if identifier == "selection" and payload.get("app_ids"):
        pass
    elif identifier.lower() == "example":
        identifier = "example"
    elif not re.fullmatch(r"[0-9]{17}", identifier):
        url = urlsplit(identifier)
        if url.scheme not in {"http", "https"} or url.netloc.lower() not in {
            "steamcommunity.com", "store.steampowered.com"
        } or url.query or url.fragment:
            raise InputError("Use a 17-digit SteamID64 or a Steam profile URL without query parameters.")
        pattern = (r"/(profiles/[0-9]{17}|id/[A-Za-z0-9_-]{1,64})/?"
                   if url.netloc.lower() == "steamcommunity.com" else
                   r"/wishlist/(profiles/[0-9]{17}|id/[A-Za-z0-9_-]{1,64})/?")
        if not re.fullmatch(pattern, url.path):
            raise InputError("Use a Steam /profiles/ or /id/ profile URL.")
    regions = payload["regions"]
    if not isinstance(regions, list) or not 1 <= len(regions) <= MAX_COMPARISONS:
        raise InputError(f"Choose between one and {MAX_COMPARISONS} comparison storefronts.")
    try:
        config = ComparisonConfig.from_regions(regions, home=payload.get("home", "pl"))
    except ValueError as exc:
        raise InputError(str(exc)) from exc
    if not isinstance(payload.get("order", "priority"), str) or payload.get("order", "priority") not in WISHLIST_ORDERS:
        raise InputError("Choose a supported wishlist loading order.")
    if payload.get("offer_basis", "game") not in ("game", "best"):
        raise InputError("Choose game price or Steam's best offer as primary.")
    validate_exclusions(payload.get("excluded_app_ids", []))
    for field in ("app_ids", "added_app_ids"):
        if field in payload:
            ids = payload[field]
            if (not isinstance(ids, list) or not 1 <= len(ids) <= 1000
                    or any(not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]{0,9}", value)
                           or int(value) > 4294967295 for value in ids)
                    or len(set(ids)) != len(ids)):
                raise InputError("Supply 1 to 1,000 unique Steam App IDs.")
    if "app_ids" in payload and not set(payload.get("added_app_ids", [])) <= set(payload["app_ids"]):
        raise InputError("Added games must belong to the selection.")
    return identifier, config


def validate_exclusions(values):
    if (not isinstance(values, list) or len(values) > 10000 or
            any(not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,12}", value) for value in values) or
            len(set(values)) != len(values)):
        raise InputError("Supply up to 10,000 unique removed product IDs.")
    return values


def validate_library_request(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("order", "name"), str) or payload.get("order", "name") not in {"name", "steam"}:
        raise InputError("Choose Name or Steam order for your library.")
    identifier, config = validate_request({**payload, "order": "name" if payload.get("order", "name") == "name" else "priority"})
    if identifier == "example" or "store.steampowered.com" in identifier:
        raise InputError("Use a 17-digit SteamID64 or a Steam community profile URL for your library.")
    return identifier, config


def validate_creator_request(payload):
    if not isinstance(payload, dict) or not {"regions", "mode"} <= payload.keys() or payload.keys() - {"regions", "home", "mode", "creator_id", "start", "app_ids", "selector", "excluded_app_ids", "catalog_memberships"}:
        raise InputError("Supply catalog comparison settings.")
    if not isinstance(payload["mode"], str) or payload["mode"] not in {"featured", "catalog", "products"}:
        raise InputError("Choose featured games or a catalog.")
    regions = payload["regions"]
    if not isinstance(regions, list):
        raise InputError(f"Choose between one and {MAX_COMPARISONS} comparison storefronts.")
    config = ComparisonConfig.from_regions(regions, home=payload.get("home", "pl"))
    validate_exclusions(payload.get("excluded_app_ids", []))
    source = {"mode": payload["mode"]}
    if payload["mode"] == "products":
        app_ids = payload.get("app_ids")
        if (not isinstance(app_ids, list) or not 1 <= len(app_ids) <= 1000 or
                any(not isinstance(app_id, str) or not re.fullmatch(r"[0-9]{1,12}", app_id) for app_id in app_ids) or
                len(set(app_ids)) != len(app_ids) or "creator_id" in payload or "start" in payload):
            raise InputError("Supply up to 1,000 unique product IDs.")
        source["app_ids"] = list(app_ids)
        if "catalog_memberships" in payload:
            memberships = payload["catalog_memberships"]
            if (not isinstance(memberships, dict) or len(memberships) > 20 or
                    any(not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", key)
                        or not isinstance(ids, list) or len(ids) > 1000
                        or any(not isinstance(value, str) for value in ids)
                        or len(set(ids)) != len(ids) or not set(ids) <= set(app_ids)
                        for key, ids in memberships.items())):
                raise InputError("Supply up to 20 catalog memberships from the selected products.")
            source["catalog_memberships"] = deepcopy(memberships)
    elif payload["mode"] == "catalog":
        creator_id, start = payload.get("creator_id"), payload.get("start", 0)
        if "selector" in payload:
            selector = validate_selector(payload["selector"])
            if creator_id != selector_id(selector):
                raise InputError("Creator selection does not match its ID.")
            source["selector"] = selector
        elif not isinstance(creator_id, str) or creator_id not in CREATORS:
            raise InputError("Choose a developer or publisher from search.")
        if isinstance(start, bool) or not isinstance(start, int) or not 0 <= start <= 100_000:
            raise InputError("Invalid catalog page.")
        source.update(creator_id=creator_id, start=start)
    elif "creator_id" in payload or "start" in payload:
        raise InputError("Featured comparisons do not take a catalog page.")
    if payload["mode"] != "products" and "app_ids" in payload:
        raise InputError("This comparison does not take product IDs.")
    if payload["mode"] != "catalog" and "selector" in payload:
        raise InputError("Only catalog comparisons take a creator selection.")
    if "catalog_memberships" in payload and payload["mode"] != "products":
        raise InputError("Only explicit products accept catalog memberships.")
    return config, source


class WebApplication:
    def __init__(self, manager, origin="http://127.0.0.1:8765", asset_directory=None,
                 *, owned_library_enabled=OWNED_LIBRARY_ENABLED):
        parsed = urlsplit(origin)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.path not in {"", "/"} or parsed.query or parsed.fragment or parsed.username:
            raise ValueError("WEB_ORIGIN must be an http(s) origin without a path")
        self.origin = origin.rstrip("/")
        self.host = parsed.netloc
        self.manager = manager
        self.owned_library_enabled = owned_library_enabled
        self.assets = Path(asset_directory or Path(__file__).resolve().parent.parent / "web")

    def __call__(self, environ, start_response):
        method, path = environ.get("REQUEST_METHOD", "GET"), environ.get("PATH_INFO", "/")
        headers = [("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "no-referrer"),
                   ("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https://shared.akamai.steamstatic.com https://avatars.fastly.steamstatic.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"),
                   ("Cache-Control", "no-store")]
        def respond(code, data, content_type="application/json; charset=utf-8"):
            body = data if isinstance(data, bytes) else json.dumps(data, allow_nan=False).encode("utf-8")
            start_response(code, headers + [("Content-Type", content_type), ("Content-Length", str(len(body)))])
            return [body]
        if environ.get("HTTP_HOST", "").lower() != self.host.lower():
            return respond("400 Bad Request", {"error": "Unrecognized host."})
        if path in ASSETS and method in {"GET", "HEAD"}:
            filename, content_type = ASSETS[path]
            content = (self.assets / filename).read_bytes()
            if filename == "index.html":
                content = content.replace(b"{{APP_VERSION}}", __version__.encode("ascii"))
                content = content.replace(b"{{STOREFRONTS}}", escape(json.dumps(dict(STOREFRONTS)), quote=True).encode("utf-8"))
                content = content.replace(b"{{OWNED_LIBRARY_ENABLED}}", b"true" if self.owned_library_enabled else b"false")
                if self.owned_library_enabled:
                    content = content.replace(b'<button id="library-tab" hidden', b'<button id="library-tab"')
            return respond("200 OK", content if method == "GET" else b"", content_type)
        if path == "/api/health" and method == "GET":
            return respond("200 OK", {"status": "ok", "version": __version__})
        if path == "/api/creators" and method == "GET":
            return respond("200 OK", {"creators": [creator.public() for creator in FEATURED_CREATORS],
                                       "developers": [c.public() for c in featured_by_role("developer")],
                                       "publishers": [c.public() for c in featured_by_role("publisher")]})
        if method == "POST":
            if path == "/api/library-jobs" and not self.owned_library_enabled:
                return respond("404 Not Found", {"error": "Owned-library comparisons are not enabled."})
            if environ.get("HTTP_ORIGIN") != self.origin or environ.get("CONTENT_TYPE", "").split(";", 1)[0] != "application/json":
                return respond("403 Forbidden", {"error": "Use this app to submit a comparison."})
            try:
                length = int(environ.get("CONTENT_LENGTH", "0"))
                body_limit = (262144 if path in {"/api/jobs", "/api/creator-jobs"} or path.endswith(("/remove", "/currencies"))
                              else 8192 if path == "/api/creators/search" else 2048)
                if not 0 < length <= body_limit:
                    raise ValueError()
                payload = json.loads(environ["wsgi.input"].read(length))
            except (ValueError, UnicodeDecodeError):
                return respond("400 Bad Request", {"error": "Invalid request body."})
            if path == "/api/games/search":
                try:
                    if not isinstance(payload, dict) or set(payload) != {"query", "home"} or payload["home"] not in STOREFRONTS:
                        raise ValueError("Supply a game name and supported storefront.")
                    service = self.manager.game_search
                    if not service.lock.acquire(blocking=False):
                        return respond("429 Too Many Requests", {"error": "A game search is in progress. Try again shortly."})
                    try:
                        client = RetryingJsonHttpClient(UrllibJsonHttpClient(timeout=15), gate=self.manager.gate,
                                                       policy=RetryPolicy(max_attempts=2, maximum_delay=5))
                        return respond("200 OK", service.search(client, payload["query"], payload["home"]))
                    finally:
                        service.lock.release()
                except (ValueError, TypeError):
                    return respond("400 Bad Request", {"error": "Enter a game name of 2 to 100 characters and a supported storefront."})
                except HttpClientError as exc:
                    return respond("503 Service Unavailable", {"error": NETWORK_ACCESS_MESSAGE if is_network_access_denied(exc)
                                   else "Steam game search is unavailable. Try again, or enter an App ID."})
            if path == "/api/creators/search":
                try:
                    if not isinstance(payload, dict) or set(payload) not in ({"query", "home"}, {"query", "home", "role"}):
                        raise ValueError("Supply a developer or publisher name and storefront.")
                    role = payload.get("role")
                    if "role" in payload and role not in ("developer", "publisher"):
                        raise ValueError("Choose developers or publishers.")
                    term = validate_search_query(payload["query"])
                    home = payload["home"]
                    if not isinstance(home, str) or home not in STOREFRONTS:
                        raise ValueError("Choose a supported storefront.")
                except ValueError as exc:
                    return respond("400 Bad Request", {"error": str(exc)})
                service = self.manager.creator_search
                if not service.lock.acquire(blocking=False):
                    return respond("429 Too Many Requests", {"error": "A catalog search is in progress. Try again shortly."})
                try:
                    client = RetryingJsonHttpClient(OrganizationHttpClient(timeout=15), gate=self.manager.gate,
                                                     policy=RetryPolicy(max_attempts=2, maximum_delay=5))
                    return respond("200 OK", service.search(client, term, home, role))
                except HttpClientError as exc:
                    return respond("503 Service Unavailable", {"error": NETWORK_ACCESS_MESSAGE if is_network_access_denied(exc)
                                   else "Steam developer/publisher search is unavailable. Please try again shortly."})
                finally:
                    service.lock.release()
            if path in {"/api/jobs", "/api/creator-jobs", "/api/library-jobs"}:
                try:
                    creator_request = None
                    if path == "/api/creator-jobs":
                        config, creator_request = validate_creator_request(payload)
                        identifier = "creators"
                    elif path == "/api/library-jobs":
                        identifier, config = validate_library_request(payload)
                    else:
                        identifier, config = validate_request(payload)
                    job = self.manager.submit(
                        identifier,
                        config,
                        environ.get("REMOTE_ADDR", "unknown"),
                        order=("name" if payload.get("order", "name") == "name" else "priority") if path == "/api/library-jobs" else payload.get("order", "priority"),
                        creator_request=creator_request,
                        library=path == "/api/library-jobs",
                        excluded_app_ids=payload.get("excluded_app_ids", []),
                        app_ids=payload.get("app_ids") if path == "/api/jobs" else None,
                        added_app_ids=payload.get("added_app_ids", []) if path == "/api/jobs" else (),
                        offer_basis=payload.get("offer_basis", "game") if path == "/api/jobs" else "game",
                    )
                except ValueError as exc:
                    return respond("400 Bad Request", {"error": str(exc)})
                except BusyError as exc:
                    return respond("429 Too Many Requests", {"error": str(exc)})
                return respond("202 Accepted", {"id": job.id, "token": job.token})
        match = re.fullmatch(r"/api/jobs/([A-Za-z0-9_-]{32})(/cancel|/currencies|/remove|/remove-catalogs)?", path)
        if match and ((method == "GET" and not match[2]) or (method == "POST" and match[2])):
            authorization = environ.get("HTTP_AUTHORIZATION", "")
            token = authorization[7:] if authorization.startswith("Bearer ") else ""
            job = self.manager.get(match[1], token)
            if job is None:
                return respond("404 Not Found", {"error": "This comparison is unavailable or has expired."})
            if match[2] == "/remove-catalogs":
                if not job.creator_request:
                    return respond("400 Bad Request", {"error": "Only catalog comparisons support catalog cleanup."})
                try:
                    if (not isinstance(payload, dict) or not {"catalog_ids"} <= payload.keys()
                            or payload.keys() - {"catalog_ids", "app_ids"}):
                        raise InputError("Supply removed catalog IDs.")
                    ids = payload["catalog_ids"]
                    if (not isinstance(ids, list) or not 1 <= len(ids) <= 20
                            or any(not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", key) for key in ids)
                            or len(set(ids)) != len(ids)):
                        raise InputError("Supply 1 to 20 unique catalog IDs.")
                    app_ids = validate_exclusions(payload.get("app_ids", []))
                    if len(app_ids) > 1000:
                        raise InputError("Cleanup accepts up to 1,000 product IDs per request.")
                    job.remove_catalogs(ids, app_ids)
                except ValueError as exc:
                    return respond("400 Bad Request", {"error": str(exc)})
                return respond("200 OK", {"removed_catalogs": ids})
            if match[2] == "/remove":
                if job.library and not self.owned_library_enabled:
                    return respond("404 Not Found", {"error": "Owned-library comparisons are not enabled."})
                try:
                    if not isinstance(payload, dict) or set(payload) != {"app_ids"} or not payload["app_ids"]:
                        raise InputError("Supply removed product IDs.")
                    app_ids = validate_exclusions(payload["app_ids"])
                    job.remove_titles(app_ids)
                except ValueError as exc:
                    return respond("400 Bad Request", {"error": str(exc)})
                return respond("200 OK", {"removed": app_ids})
            if match[2] == "/currencies":
                if job.library and not self.owned_library_enabled:
                    return respond("404 Not Found", {"error": "Owned-library comparisons are not enabled."})
                try:
                    allowed = {"home", "regions"}
                    if not job.creator_request and not job.library:
                        allowed.add("excluded_app_ids")
                    if not isinstance(payload, dict) or not {"regions"} <= payload.keys() <= allowed:
                        raise InputError("Supply a baseline and comparison storefronts.")
                    _, config = validate_request({"identifier": "example", **payload})
                    updated = self.manager.change_currencies(
                        job, config, environ.get("REMOTE_ADDR", "unknown"),
                        excluded_app_ids=payload.get("excluded_app_ids", ()),
                    )
                except ValueError as exc:
                    return respond("400 Bad Request", {"error": str(exc)})
                except BusyError as exc:
                    return respond("429 Too Many Requests", {"error": str(exc)})
                return respond("202 Accepted", {"id": updated.id, "token": updated.token,
                                                 "previous_job_id": job.id})
            if match[2] == "/cancel":
                self.manager.cancel_job(job)
                _, snapshot = poll_job(job)
                return respond("200 OK", snapshot)
            tag, snapshot = poll_job(
                job,
                environ.get("HTTP_IF_NONE_MATCH", ""),
                cursor=environ.get("HTTP_X_WISHLIST_CURSOR", ""),
                progress_only=environ.get("HTTP_X_JOB_PROGRESS") == "1",
            )
            headers.append(("Vary", "X-Wishlist-Cursor, X-Job-Progress"))
            headers.append(("ETag", tag))
            if snapshot is None:
                start_response("304 Not Modified", headers)
                return []
            return respond("200 OK", snapshot)
        return respond("404 Not Found", {"error": "Not found."})


def create_app(*, origin=None):
    data = runtime_data_directory()
    configure_event_logging(data)
    return WebApplication(JobManager(data, api_key=os.environ.get("STEAM_WEB_API_KEY", "")),
                          origin=os.environ.get("WEB_ORIGIN", origin or "http://127.0.0.1:8765"))
