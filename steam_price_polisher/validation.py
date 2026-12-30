"""Validate decoded API payloads before dispatch to comparison and search services."""

import re
from copy import deepcopy
from typing import Any, Literal, NotRequired, TypeGuard, TypedDict
from urllib.parse import urlsplit

from .analysis import WISHLIST_ORDERS
from .configuration import ComparisonConfig, MAX_COMPARISONS, STOREFRONTS
from .creators import CREATORS, selector_id, validate_search_query, validate_selector


class InputError(ValueError):
    """Invalid comparison input that can be described to the caller."""


class FeaturedRequest(TypedDict):
    mode: Literal["featured"]


class CatalogRequest(TypedDict):
    mode: Literal["catalog"]
    creator_id: str
    start: int
    selector: NotRequired[dict[str, str]]


class ProductsRequest(TypedDict):
    mode: Literal["products"]
    app_ids: list[str]
    catalog_memberships: NotRequired[dict[str, list[str]]]


type CreatorRequest = FeaturedRequest | CatalogRequest | ProductsRequest


class JobSubmission(TypedDict):
    identifier: str
    config: ComparisonConfig
    order: str
    creator_request: CreatorRequest | None
    library: bool
    excluded_app_ids: tuple[str, ...]
    app_ids: tuple[str, ...] | None
    added_app_ids: tuple[str, ...]
    offer_basis: str


def _storefronts(payload: dict[str, Any], *, catalog: bool = False) -> ComparisonConfig:
    regions = payload["regions"]
    # Catalog requests use ComparisonConfig's existing count and error messages.
    if not isinstance(regions, list) or (not catalog and not 1 <= len(regions) <= MAX_COMPARISONS):
        raise InputError(f"Choose between one and {MAX_COMPARISONS} comparison storefronts.")
    try:
        return ComparisonConfig.from_regions(regions, home=payload.get("home", "pl"))
    except ValueError as exc:
        raise InputError(str(exc)) from exc


def _product_ids(values: object, limit: int) -> TypeGuard[list[str]]:
    """Catalog and exclusion IDs can be wider than manually entered Steam App IDs."""
    return (isinstance(values, list) and len(values) <= limit
            and all(isinstance(value, str) and re.fullmatch(r"[0-9]{1,12}", value) for value in values)
            and len(set(values)) == len(values))


def _catalog_id(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,100}", value) is not None


def _identifier(raw: object, *, has_selection: bool) -> str:
    if not isinstance(raw, str) or not 1 <= len(raw.strip()) <= 200:
        raise InputError("Enter a SteamID64 or a Steam profile URL.")
    identifier = raw.strip()
    if identifier == "selection" and has_selection:
        return identifier
    if identifier.lower() == "example":
        return "example"
    if not re.fullmatch(r"[0-9]{17}", identifier):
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
    return identifier


def validate_request(payload: object) -> tuple[str, ComparisonConfig]:
    required = {"identifier", "regions"}
    allowed = {*required, "home", "order", "offer_basis", "excluded_app_ids", "app_ids", "added_app_ids"}
    if not isinstance(payload, dict) or not required <= payload.keys() <= allowed:
        raise InputError("Supply a Steam profile and comparison regions.")
    identifier = _identifier(payload["identifier"], has_selection=bool(payload.get("app_ids")))
    config = _storefronts(payload)
    order = payload.get("order", "priority")
    if not isinstance(order, str) or order not in WISHLIST_ORDERS:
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


def validate_exclusions(values: object) -> list[str]:
    if not _product_ids(values, 10000):
        raise InputError("Supply up to 10,000 unique removed product IDs.")
    return values


def _library_request(payload: object) -> tuple[str, ComparisonConfig, str]:
    if not isinstance(payload, dict) or payload.get("order", "name") not in ("name", "steam"):
        raise InputError("Choose Name or Steam order for your library.")
    order = "priority" if payload.get("order") == "steam" else "name"
    identifier, config = validate_request({**payload, "order": order})
    if identifier == "example" or "store.steampowered.com" in identifier:
        raise InputError("Use a 17-digit SteamID64 or a Steam community profile URL for your library.")
    return identifier, config, order


def validate_library_request(payload: object) -> tuple[str, ComparisonConfig]:
    identifier, config, _ = _library_request(payload)
    return identifier, config


def validate_creator_request(payload: object) -> tuple[ComparisonConfig, CreatorRequest]:
    required = {"regions", "mode"}
    allowed = {*required, "home", "creator_id", "start", "app_ids", "selector", "excluded_app_ids", "catalog_memberships"}
    if not isinstance(payload, dict) or not required <= payload.keys() <= allowed:
        raise InputError("Supply catalog comparison settings.")
    if not isinstance(payload["mode"], str) or payload["mode"] not in {"featured", "catalog", "products"}:
        raise InputError("Choose featured games or a catalog.")
    config = _storefronts(payload, catalog=True)
    validate_exclusions(payload.get("excluded_app_ids", []))
    source: CreatorRequest
    if payload["mode"] == "products":
        app_ids = payload.get("app_ids")
        if not _product_ids(app_ids, 1000) or not app_ids or "creator_id" in payload or "start" in payload:
            raise InputError("Supply up to 1,000 unique product IDs.")
        source = {"mode": "products", "app_ids": list(app_ids)}
        if "catalog_memberships" in payload:
            memberships = payload["catalog_memberships"]
            selected = set(app_ids)
            if (not isinstance(memberships, dict) or len(memberships) > 20 or
                    any(not _catalog_id(key) or not _product_ids(ids, 1000) or not selected.issuperset(ids)
                        for key, ids in memberships.items())):
                raise InputError("Supply up to 20 catalog memberships from the selected products.")
            source["catalog_memberships"] = deepcopy(memberships)
    elif payload["mode"] == "catalog":
        selector = None
        creator_id, start = payload.get("creator_id"), payload.get("start", 0)
        if "selector" in payload:
            selector = validate_selector(payload["selector"])
            if not isinstance(creator_id, str) or creator_id != selector_id(selector):
                raise InputError("Creator selection does not match its ID.")
        elif not isinstance(creator_id, str) or creator_id not in CREATORS:
            raise InputError("Choose a developer or publisher from search.")
        if isinstance(start, bool) or not isinstance(start, int) or not 0 <= start <= 100_000:
            raise InputError("Invalid catalog page.")
        source = {"mode": "catalog", "creator_id": creator_id, "start": start}
        if selector is not None:
            source["selector"] = selector
    else:
        if "creator_id" in payload or "start" in payload:
            raise InputError("Featured comparisons do not take a catalog page.")
        source = {"mode": "featured"}
    if payload["mode"] != "products" and "app_ids" in payload:
        raise InputError("This comparison does not take product IDs.")
    if payload["mode"] != "catalog" and "selector" in payload:
        raise InputError("Only catalog comparisons take a creator selection.")
    if "catalog_memberships" in payload and payload["mode"] != "products":
        raise InputError("Only explicit products accept catalog memberships.")
    return config, source


def validate_submission(payload: dict[str, Any], source: str) -> JobSubmission:
    """Keep source-specific defaults out of the route and forward only validated fields."""
    creator_request = None
    order = "priority"
    if source == "creators":
        config, creator_request = validate_creator_request(payload)
        identifier = "creators"
    elif source == "library":
        identifier, config, order = _library_request(payload)
    elif source == "wishlist":
        identifier, config = validate_request(payload)
        order = payload.get("order", "priority")
    else:
        raise ValueError("Unsupported comparison source.")

    wishlist = source == "wishlist"
    return JobSubmission(
        identifier=identifier, config=config, order=order, creator_request=creator_request,
        library=source == "library", excluded_app_ids=tuple(payload.get("excluded_app_ids", ())),
        app_ids=tuple(payload["app_ids"]) if wishlist and "app_ids" in payload else None,
        added_app_ids=tuple(payload.get("added_app_ids", ())) if wishlist else (),
        offer_basis=payload.get("offer_basis", "game") if wishlist else "game",
    )


def validate_currency_change(payload: object, *, wishlist: bool) -> tuple[ComparisonConfig, list[str]]:
    allowed = {"home", "regions"}
    if wishlist:
        allowed.add("excluded_app_ids")
    if not isinstance(payload, dict) or not {"regions"} <= payload.keys() <= allowed:
        raise InputError("Supply a baseline and comparison storefronts.")
    return _storefronts(payload), validate_exclusions(payload.get("excluded_app_ids", []))


def validate_title_removal(payload: object) -> list[str]:
    if not isinstance(payload, dict) or set(payload) != {"app_ids"} or not payload["app_ids"]:
        raise InputError("Supply removed product IDs.")
    return validate_exclusions(payload["app_ids"])


def validate_catalog_removal(payload: object) -> tuple[list[str], list[str]]:
    if not isinstance(payload, dict) or not {"catalog_ids"} <= payload.keys() <= {"catalog_ids", "app_ids"}:
        raise InputError("Supply removed catalog IDs.")
    ids = payload["catalog_ids"]
    if (not isinstance(ids, list) or not 1 <= len(ids) <= 20
            or not all(_catalog_id(key) for key in ids) or len(set(ids)) != len(ids)):
        raise InputError("Supply 1 to 20 unique catalog IDs.")
    app_ids = validate_exclusions(payload.get("app_ids", []))
    if len(app_ids) > 1000:
        raise InputError("Cleanup accepts up to 1,000 product IDs per request.")
    return ids, app_ids


def validate_game_search(payload: object) -> tuple[object, str]:
    # GameSearch checks the query after the route has acquired its search lock.
    if (not isinstance(payload, dict) or set(payload) != {"query", "home"}
            or not isinstance(payload["home"], str) or payload["home"] not in STOREFRONTS):
        raise InputError("Supply a game name and supported storefront.")
    return payload["query"], payload["home"]


def validate_creator_search(payload: object) -> tuple[str, str, str | None]:
    if not isinstance(payload, dict) or set(payload) not in ({"query", "home"}, {"query", "home", "role"}):
        raise InputError("Supply a developer or publisher name and storefront.")
    role = payload.get("role")
    if "role" in payload and role not in ("developer", "publisher"):
        raise InputError("Choose developers or publishers.")
    term = validate_search_query(payload["query"])
    home = payload["home"]
    if not isinstance(home, str) or home not in STOREFRONTS:
        raise InputError("Choose a supported storefront.")
    return term, home, role
