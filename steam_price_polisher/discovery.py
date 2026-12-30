"""Product selection and private catalog metadata for one comparison."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import asdict, dataclass, field, replace

from .analysis import STEAM_WISHLIST_ORDERS, deduplicate_wishlist
from .creators import CREATORS, FEATURED_CREATORS, CatalogPage, CreatorCatalogService, CreatorSearchService
from .http_client import JsonHttpClient, NETWORK_ACCESS_MESSAGE
from .models import WishlistFailure, WishlistItem
from .owned_library import LibraryAccessError
from .steam_access import SteamClient
from .validation import CreatorRequest, InputError

EXAMPLE_WISHLIST = (
    WishlistItem("413150", "Stardew Valley"),
    WishlistItem("1145360", "Hades"),
    WishlistItem("1091500", "Cyberpunk 2077"),
    WishlistItem("640820", "Pathfinder: Kingmaker"),
    WishlistItem("1245620", "ELDEN RING"),
    WishlistItem("367520", "Hollow Knight"),
    WishlistItem("292030", "The Witcher 3: Wild Hunt"),
)


@dataclass(frozen=True, repr=False)
class DiscoveryResult:
    items: tuple[WishlistItem, ...]
    memberships: dict[str, list[str]] = field(default_factory=dict)
    catalogs: dict[str, CatalogPage] = field(default_factory=dict)
    warnings: tuple[str, ...] = ()

    def orphaned(self, removed_catalogs: set[str]) -> set[str]:
        """A shared product survives as long as one of its catalogs remains."""
        return {key for key, ids in self.memberships.items()
                if ids and removed_catalogs.issuperset(ids)}

    def filtered(self, removed_titles: set[str], removed_catalogs: set[str]) -> DiscoveryResult:
        """Apply the latest removals without changing provider data or source jobs."""
        return DiscoveryResult(
            items=tuple(item for item in self.items if item.app_id not in removed_titles),
            memberships={
                key: [catalog for catalog in ids if catalog not in removed_catalogs]
                for key, ids in self.memberships.items() if key not in removed_titles
            },
            catalogs={
                key: {**page, "products": [item for item in page["products"]
                                           if item["app_id"] not in removed_titles]}
                for key, page in self.catalogs.items() if key not in removed_catalogs
            },
            warnings=self.warnings,
        )


@dataclass(frozen=True, kw_only=True, repr=False)
class DiscoveryRequest:
    """Snapshot of the selection inputs, taken before making any upstream calls."""

    identifier: str
    home: str
    order: str
    previous: DiscoveryResult | None = None
    app_ids: tuple[str, ...] | None = None
    added_app_ids: tuple[str, ...] = ()
    creator_request: CreatorRequest | None = None
    library: bool = False

    @property
    def preserve_order(self) -> bool:
        return self.previous is not None or (self.app_ids is not None and self.order not in {"price", "discount"})


@dataclass(frozen=True)
class DiscoveryFailure:
    error: str
    message: str | None = None
    error_code: str | None = None


def _catalog(request: CreatorRequest, home: str, client: Callable[[], JsonHttpClient],
             catalogs: CreatorCatalogService, search: CreatorSearchService) -> DiscoveryResult:
    memberships: dict[str, list[str]] = {}
    if request["mode"] == "products":
        for key, ids in request.get("catalog_memberships", {}).items():
            for app_id in ids:
                memberships.setdefault(app_id, []).append(key)
        return DiscoveryResult(tuple(WishlistItem(key) for key in request["app_ids"]), memberships)

    warnings: tuple[str, ...] = ()
    pages: dict[str, CatalogPage]
    if request["mode"] == "featured":
        pages = {
            creator.id: {"products": [asdict(item) for item in creator.examples],
                         "total": None, "next_start": 0, "has_more": True}
            for creator in FEATURED_CREATORS
        }
    else:
        key = request["creator_id"]
        dynamic = "selector" in request
        creator = search.resolve(client(), request["selector"], home) if dynamic else CREATORS[key]
        page = catalogs.get_page(client(), creator if dynamic else key, home, request["start"])
        pages = {key: {**page, "creator": creator.public()}}
        if page["source"] == "stale cache":
            warnings = ("Steam's catalog could not be refreshed. Showing a cached catalog page.",)

    items = []
    for key, page in pages.items():
        for product in page["products"]:
            memberships.setdefault(product["app_id"], []).append(key)
            items.append(WishlistItem(product["app_id"], product["name"]))
    return DiscoveryResult(deduplicate_wishlist(items), memberships, pages, warnings)


def _library(identifier: str, steam: SteamClient, max_games: int,
             check_cancelled: Callable[[], None]) -> DiscoveryResult | DiscoveryFailure:
    try:
        library = steam.get_owned_library(identifier)
    except LibraryAccessError as exc:
        return DiscoveryFailure(str(exc), "Library retrieval failed.", exc.code)
    check_cancelled()
    items = deduplicate_wishlist(library.items)
    if len(items) > max_games:
        return DiscoveryFailure(
            f"This version supports up to {max_games} owned games per comparison. "
            "This library exceeds that limit; no partial library was compared.",
            error_code="library_limit",
        )
    return DiscoveryResult(items)


def _wishlist(request: DiscoveryRequest, steam: SteamClient, max_games: int, has_api_key: bool,
              check_cancelled: Callable[[], None]) -> DiscoveryResult | DiscoveryFailure:
    result = steam.get_wishlist(request.identifier)
    check_cancelled()
    if result.failure is not None:
        messages = {
            WishlistFailure.NETWORK_ACCESS_DENIED: NETWORK_ACCESS_MESSAGE,
            WishlistFailure.TLS: "The server could not verify its secure connection to Steam. This is a server connection problem, not a wishlist privacy setting.",
            WishlistFailure.REQUEST: "Steam could not be reached to load your wishlist. Please try again shortly.",
            WishlistFailure.INVALID_RESPONSE: "Steam returned an unreadable wishlist response. Please try again shortly.",
            WishlistFailure.VANITY: "Could not resolve that custom profile URL. Try your numeric SteamID64 instead.",
        }
        return DiscoveryFailure(messages[result.failure], "Wishlist retrieval failed.", result.failure.value)
    items = deduplicate_wishlist(result.items)
    if not items:
        message = "No public wishlist games were found. Check your profile and wishlist privacy settings."
        if "/id/" in request.identifier and not has_api_key:
            message += " Try your numeric SteamID64; custom URL resolution is not configured on this server."
        return DiscoveryFailure(message, "No games to compare.")
    if len(items) > max_games:
        return DiscoveryFailure(f"This version supports up to {max_games} wishlist games per comparison.")
    if any(not re.fullmatch(r"[0-9]{1,12}", item.app_id) for item in items):
        raise ValueError("Invalid app ID")
    if request.order in STEAM_WISHLIST_ORDERS:
        ordered = steam.get_wishlist_order(request.identifier, items, STEAM_WISHLIST_ORDERS[request.order], request.home)
        check_cancelled()
        if ordered.failure:
            error = (NETWORK_ACCESS_MESSAGE if ordered.failure is WishlistFailure.NETWORK_ACCESS_DENIED else
                     "Steam could not provide the selected loading order. Retry, or choose another order.")
            return DiscoveryFailure(error, "Wishlist ordering failed.", ordered.failure.value)
        items = ordered.items
    return DiscoveryResult(items)


def discover(request: DiscoveryRequest, *, steam: SteamClient, client: Callable[[], JsonHttpClient],
             catalogs: CreatorCatalogService, creator_search: CreatorSearchService, max_games: int,
             has_api_key: bool, check_cancelled: Callable[[], None]) -> DiscoveryResult | DiscoveryFailure:
    """Resolve one source without changing the job or holding locks during network calls."""
    result: DiscoveryResult | DiscoveryFailure
    if request.previous is not None:
        result = request.previous
    elif request.app_ids is not None:
        result = DiscoveryResult(tuple(WishlistItem(key) for key in request.app_ids))
    elif request.creator_request:
        result = _catalog(request.creator_request, request.home, client, catalogs, creator_search)
        if len(result.items) > max_games:
            raise InputError("Too many products in this comparison.")
    elif request.library:
        result = _library(request.identifier, steam, max_games, check_cancelled)
        if isinstance(result, DiscoveryFailure) or not result.items:
            return result
    elif request.identifier == "example":
        result = DiscoveryResult(EXAMPLE_WISHLIST)
    else:
        result = _wishlist(request, steam, max_games, has_api_key, check_cancelled)
        if isinstance(result, DiscoveryFailure):
            return result

    if request.previous is None and request.app_ids is None:
        added = (WishlistItem(key) for key in request.added_app_ids)
        result = replace(result, items=deduplicate_wishlist((*result.items, *added)))
    if len(result.items) > max_games:
        raise InputError("Too many games in this comparison.")
    return result
