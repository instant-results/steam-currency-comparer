"""Same-origin WSGI web app with bounded, private, cancellable analysis jobs.

One analysis worker shares the Steam pacing gate. Deploy with one WSGI process;
job state is in memory and expires after one hour. Regional price cache persists.
"""
from __future__ import annotations

from collections.abc import Mapping
from html import escape
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit
from wsgiref.types import StartResponse, WSGIEnvironment

from .browser_sessions import BrowserSessions
from .configuration import STOREFRONTS
from .http_client import HttpClientError, UrllibJsonHttpClient, NETWORK_ACCESS_MESSAGE, is_network_access_denied
from .job_polling import poll_job
from .jobs import BusyError, JobManager
from .request_policy import RetryingJsonHttpClient, RetryPolicy
from .validation import (
    validate_catalog_removal, validate_creator_search, validate_currency_change,
    validate_game_search, validate_submission, validate_title_removal,
)
from .version import __version__
from .creators import FEATURED_CREATORS, featured_by_role
from .organization_urls import OrganizationHttpClient
from .event_log import configure_event_logging, runtime_data_directory

# Keep the existing Python validator imports available to callers of web_app.
from .validation import (
    InputError as InputError, validate_creator_request as validate_creator_request,
    validate_exclusions as validate_exclusions, validate_library_request as validate_library_request,
    validate_request as validate_request,
)

JOB_SOURCES = {"/api/jobs": "wishlist", "/api/creator-jobs": "creators", "/api/library-jobs": "library"}
SESSION_REQUIRED = "Allow cookies for this site to start a live comparison."

# TODO: Enable only after authenticated owned-library live QA is complete.
OWNED_LIBRARY_ENABLED = False
ASSETS = {"/": ("index.html", "text/html; charset=utf-8"),
          "/privacy": ("privacy.html", "text/html; charset=utf-8"),
          "/money.js": ("money.js", "text/javascript; charset=utf-8"),
          "/welcome.js": ("welcome.js", "text/javascript; charset=utf-8"),
          "/welcome.json": ("welcome.json", "application/json; charset=utf-8"),
          "/app.js": ("app.js", "text/javascript; charset=utf-8"),
          "/app.css": ("app.css", "text/css; charset=utf-8"),
          "/favicon.svg": ("favicon.svg", "image/svg+xml"),
          "/creators.js": ("creators.js", "text/javascript; charset=utf-8"),
          "/library.js": ("library.js", "text/javascript; charset=utf-8"),
          "/games.js": ("games.js", "text/javascript; charset=utf-8"),
          "/steam-logo.svg": ("steam-logo.svg", "image/svg+xml"),
          "/flags.svg": ("flags.svg", "image/svg+xml")}


class WebApplication:
    def __init__(self, manager: JobManager, origin: str = "http://127.0.0.1:8765",
                 asset_directory: str | Path | None = None, *,
                 owned_library_enabled: bool = OWNED_LIBRARY_ENABLED) -> None:
        parsed = urlsplit(origin)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.path not in {"", "/"} or parsed.query or parsed.fragment or parsed.username:
            raise ValueError("WEB_ORIGIN must be an http(s) origin without a path")
        self.origin = origin.rstrip("/")
        self.host = parsed.netloc
        secure = parsed.scheme == "https"
        self.sessions = BrowserSessions(secure=secure, port=parsed.port or (443 if secure else 80))
        self.manager = manager
        self.owned_library_enabled = owned_library_enabled
        self.assets = Path(asset_directory or Path(__file__).resolve().parent.parent / "web")

    def __call__(self, environ: WSGIEnvironment, start_response: StartResponse) -> list[bytes]:
        method, path = environ.get("REQUEST_METHOD", "GET"), environ.get("PATH_INFO", "/")
        headers = [("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "no-referrer"),
                   ("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https://shared.akamai.steamstatic.com https://avatars.fastly.steamstatic.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"),
                   ("Cache-Control", "no-store")]

        def respond(code: str, data: Mapping[str, object] | bytes | None,
                    content_type: str = "application/json; charset=utf-8") -> list[bytes]:
            body = data if isinstance(data, bytes) else json.dumps(data, allow_nan=False).encode("utf-8")
            start_response(code, headers + [("Content-Type", content_type), ("Content-Length", str(len(body)))])
            return [body]

        def require_session() -> list[bytes]:
            # Confirm the browser stored the cookie before consuming a queue slot.
            headers.append(("Set-Cookie", self.sessions.issue()))
            return respond("428 Precondition Required", {"error_code": "session_required", "error": SESSION_REQUIRED})

        if environ.get("HTTP_HOST", "").lower() != self.host.lower():
            return respond("400 Bad Request", {"error": "Unrecognized host."})
        if path in ASSETS and method in {"GET", "HEAD"}:
            filename, content_type = ASSETS[path]
            try:
                content = (self.assets / filename).read_bytes()
            except FileNotFoundError:
                return respond("404 Not Found", {"error": "Asset unavailable."})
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
                    query, home = validate_game_search(payload)
                    service = self.manager.game_search
                    if not service.lock.acquire(blocking=False):
                        return respond("429 Too Many Requests", {"error": "A game search is in progress. Try again shortly."})
                    try:
                        client = RetryingJsonHttpClient(UrllibJsonHttpClient(timeout=15), gate=self.manager.gate,
                                                       policy=RetryPolicy(max_attempts=2, maximum_delay=5))
                        return respond("200 OK", service.search(client, query, home))
                    finally:
                        service.lock.release()
                except (ValueError, TypeError):
                    return respond("400 Bad Request", {"error": "Enter a game name of 2 to 100 characters and a supported storefront."})
                except HttpClientError as exc:
                    return respond("503 Service Unavailable", {"error": NETWORK_ACCESS_MESSAGE if is_network_access_denied(exc)
                                   else "Steam game search is unavailable. Try again, or enter an App ID."})
            if path == "/api/creators/search":
                try:
                    term, home, role = validate_creator_search(payload)
                except ValueError as exc:
                    return respond("400 Bad Request", {"error": str(exc)})
                creator_search = self.manager.creator_search
                if not creator_search.lock.acquire(blocking=False):
                    return respond("429 Too Many Requests", {"error": "A catalog search is in progress. Try again shortly."})
                try:
                    client = RetryingJsonHttpClient(OrganizationHttpClient(timeout=15), gate=self.manager.gate,
                                                     policy=RetryPolicy(max_attempts=2, maximum_delay=5))
                    return respond("200 OK", creator_search.search(client, term, home, role))
                except HttpClientError as exc:
                    return respond("503 Service Unavailable", {"error": NETWORK_ACCESS_MESSAGE if is_network_access_denied(exc)
                                   else "Steam developer/publisher search is unavailable. Please try again shortly."})
                finally:
                    creator_search.lock.release()
            if path in JOB_SOURCES:
                try:
                    submission = validate_submission(payload, JOB_SOURCES[path])
                    owner = self.sessions.owner(environ.get("HTTP_COOKIE", ""))
                    if owner is None:
                        return require_session()
                    submitted = self.manager.submit(owner=owner, **submission)
                except ValueError as exc:
                    return respond("400 Bad Request", {"error": str(exc)})
                except BusyError as exc:
                    return respond("429 Too Many Requests", {"error": str(exc)})
                return respond("202 Accepted", {"id": submitted.id, "token": submitted.token})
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
                    ids, app_ids = validate_catalog_removal(payload)
                    job.remove_catalogs(ids, app_ids)
                except ValueError as exc:
                    return respond("400 Bad Request", {"error": str(exc)})
                return respond("200 OK", {"removed_catalogs": ids})
            if match[2] == "/remove":
                if job.library and not self.owned_library_enabled:
                    return respond("404 Not Found", {"error": "Owned-library comparisons are not enabled."})
                try:
                    app_ids = validate_title_removal(payload)
                    job.remove_titles(app_ids)
                except ValueError as exc:
                    return respond("400 Bad Request", {"error": str(exc)})
                return respond("200 OK", {"removed": app_ids})
            if match[2] == "/currencies":
                if job.library and not self.owned_library_enabled:
                    return respond("404 Not Found", {"error": "Owned-library comparisons are not enabled."})
                try:
                    config, exclusions = validate_currency_change(payload, wishlist=job.is_wishlist)
                    owner = self.sessions.owner(environ.get("HTTP_COOKIE", ""))
                    if owner is None:
                        return require_session()
                    updated = self.manager.change_currencies(
                        job, config, owner,
                        excluded_app_ids=exclusions,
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


def create_app(*, origin: str | None = None) -> WebApplication:
    data = runtime_data_directory()
    configure_event_logging(data)
    return WebApplication(JobManager(data, api_key=os.environ.get("STEAM_WEB_API_KEY", "")),
                          origin=os.environ.get("WEB_ORIGIN", origin or "http://127.0.0.1:8765"))
