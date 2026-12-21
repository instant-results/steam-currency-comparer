"""Run one comparison using the services shared by the local web application."""

from __future__ import annotations

import re
from copy import deepcopy
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from .analysis import AnalysisRunner, STEAM_WISHLIST_ORDERS, deduplicate_wishlist
from .batching import BatchPolicy, CachedBatchPriceService, SteamBatchProvider
from .cache import SQLiteCache
from .creators import CREATORS, FEATURED_CREATORS, CreatorCatalogService, CreatorSearchService
from .exchange_rates import CachedExchangeRateProvider, NbpExchangeRateProvider
from .http_client import NETWORK_ACCESS_MESSAGE, UrllibJsonHttpClient
from .models import SkipCategory, WishlistFailure, WishlistItem
from .money import exact
from .owned_library import LibraryAccessError
from .request_policy import RequestGate, RetryingJsonHttpClient, RetryPolicy
from .steam_access import SteamClient

EXAMPLE_WISHLIST = (
    WishlistItem("413150", "Stardew Valley"),
    WishlistItem("1145360", "Hades"),
    WishlistItem("1091500", "Cyberpunk 2077"),
    WishlistItem("640820", "Pathfinder: Kingmaker"),
    WishlistItem("1245620", "ELDEN RING"),
    WishlistItem("367520", "Hollow Knight"),
    WishlistItem("292030", "The Witcher 3: Wild Hunt"),
)


class Cancelled(Exception):
    pass


class InputError(ValueError):
    pass


def rates_to_baseline(rates, currency):
    """Keep the ratio exact until each converted price is rounded for display."""
    baseline = exact(rates[currency].rate_to_pln)
    return {key: exact(rate.rate_to_pln) / baseline for key, rate in rates.items()}


class CancellableHttpClient:
    def __init__(self, upstream, job):
        self.upstream, self.job = upstream, job

    def get_json(self, url, headers=None):
        self.job.check_cancelled()
        result = self.upstream.get_json(url, headers)
        self.job.check_cancelled()
        return result


@dataclass(frozen=True, kw_only=True)
class ComparisonJobRunner:
    """Discover products, fetch rates and publish comparison progress to a claimed job."""

    data_directory: Path
    api_key: str = field(repr=False)
    max_games: int
    batch_policy: BatchPolicy
    gate: RequestGate
    catalogs: CreatorCatalogService
    creator_search: CreatorSearchService

    def __call__(self, job) -> None:
        with job.lock:
            creator_request = deepcopy(job.creator_request)
        def sleep(seconds):
            if job.cancel.wait(seconds):
                raise Cancelled()
        def client(gate=None):
            return RetryingJsonHttpClient(
                CancellableHttpClient(UrllibJsonHttpClient(timeout=15), job),
                gate=gate, policy=RetryPolicy(max_attempts=3, maximum_delay=15), sleep=sleep)
        # Deliberately no STEAM_COOKIE or wishlist.txt in the web service.
        steam_http = client(self.gate)
        steam = SteamClient(steam_http, request_delay=0, web_api_key=self.api_key)
        creator_membership = {}
        catalog_warnings = []
        if job.previous_job_id is not None:
            wishlist = job.loaded_items
            creator_membership = job.creator_membership
            catalog_warnings = job.catalog_warnings
            if not wishlist:
                job.update(state="complete", message="No loaded products to compare.")
                return
        elif job.request_app_ids is not None:
            wishlist = tuple(WishlistItem(app_id) for app_id in job.request_app_ids)
        elif creator_request:
            job.update(message="Loading catalog…")
            catalogs = {}
            if creator_request["mode"] == "products":
                wishlist = tuple(WishlistItem(app_id) for app_id in creator_request["app_ids"])
                for creator_id, ids in creator_request.get("catalog_memberships", {}).items():
                    for app_id in ids:
                        creator_membership.setdefault(app_id, []).append(creator_id)
            elif creator_request["mode"] == "featured":
                for creator in FEATURED_CREATORS:
                    catalogs[creator.id] = {"products": [asdict(item) for item in creator.examples],
                                           "total": None, "next_start": 0, "has_more": True}
            else:
                creator_id = creator_request["creator_id"]
                creator = (self.creator_search.resolve(client(self.gate), creator_request["selector"], job.config.home.region)
                           if "selector" in creator_request else CREATORS[creator_id])
                page = self.catalogs.get_page(client(self.gate), creator if "selector" in creator_request else creator_id, job.config.home.region,
                                              creator_request["start"])
                catalogs[creator_id] = {**page, "creator": creator.public()}
                if page["source"] == "stale cache":
                    catalog_warnings.append("Steam's catalog could not be refreshed. Showing a cached catalog page.")
            if creator_request["mode"] != "products":
                wishlist = []
                for creator_id, page in catalogs.items():
                    for product in page["products"]:
                        creator_membership.setdefault(product["app_id"], []).append(creator_id)
                        wishlist.append(WishlistItem(product["app_id"], product["name"]))
                wishlist = deduplicate_wishlist(wishlist)
            if len(wishlist) > self.max_games:
                raise InputError("Too many products in this comparison.")
            job.update(catalogs=catalogs)
        elif job.library:
            try:
                library = steam.get_owned_library(job.identifier)
            except LibraryAccessError as exc:
                job.update(state="failed", error=str(exc), error_code=exc.code, message="Library retrieval failed.")
                return
            job.check_cancelled()
            wishlist = deduplicate_wishlist(library.items)
            if len(wishlist) > self.max_games:
                job.update(state="failed", error=f"This version supports up to {self.max_games} owned games per comparison. This library exceeds that limit; no partial library was compared.", error_code="library_limit")
                return
            if not wishlist:
                job.loaded_items = ()
                job.update(state="complete", message="Steam returned an empty library. Free-to-play games are excluded.")
                return
        elif job.identifier == "example":
            wishlist = EXAMPLE_WISHLIST
        else:
            wishlist_result = steam.get_wishlist(job.identifier)
            job.check_cancelled()
            wishlist = deduplicate_wishlist(wishlist_result.items)
            if wishlist_result.failure is not None:
                messages = {
                    WishlistFailure.NETWORK_ACCESS_DENIED: NETWORK_ACCESS_MESSAGE,
                    WishlistFailure.TLS: "The server could not verify its secure connection to Steam. This is a server connection problem, not a wishlist privacy setting.",
                    WishlistFailure.REQUEST: "Steam could not be reached to load your wishlist. Please try again shortly.",
                    WishlistFailure.INVALID_RESPONSE: "Steam returned an unreadable wishlist response. Please try again shortly.",
                    WishlistFailure.VANITY: "Could not resolve that custom profile URL. Try your numeric SteamID64 instead.",
                }
                job.update(state="failed", error=messages[wishlist_result.failure],
                           error_code=wishlist_result.failure.value, message="Wishlist retrieval failed.")
                return
            if not wishlist:
                message = "No public wishlist games were found. Check your profile and wishlist privacy settings."
                if "/id/" in job.identifier and not self.api_key:
                    message += " Try your numeric SteamID64; custom URL resolution is not configured on this server."
                job.update(state="failed", error=message, message="No games to compare.")
                return
            if len(wishlist) > self.max_games:
                job.update(state="failed", error=f"This version supports up to {self.max_games} wishlist games per comparison.")
                return
            if any(not re.fullmatch(r"[0-9]{1,12}", item.app_id) for item in wishlist):
                raise ValueError("Invalid app ID")
            if job.order in STEAM_WISHLIST_ORDERS:
                ordered = steam.get_wishlist_order(job.identifier, wishlist, STEAM_WISHLIST_ORDERS[job.order], job.config.home.region)
                job.check_cancelled()
                if ordered.failure:
                    job.update(state="failed", error=NETWORK_ACCESS_MESSAGE if ordered.failure is WishlistFailure.NETWORK_ACCESS_DENIED
                               else "Steam could not provide the selected loading order. Retry, or choose another order.",
                               error_code=ordered.failure.value, message="Wishlist ordering failed.")
                    return
                wishlist = ordered.items
        if job.previous_job_id is None and job.request_app_ids is None:
            wishlist = deduplicate_wishlist((*wishlist, *(WishlistItem(app_id) for app_id in job.added_app_ids)))
        if len(wishlist) > self.max_games:
            raise InputError("Too many games in this comparison.")
        with job.lock:
            orphaned = {app_id for app_id, ids in creator_membership.items()
                        if ids and not any(key not in job.excluded_catalog_ids for key in ids)}
            job.remove_titles(orphaned)
            wishlist = tuple(item for item in wishlist if item.app_id not in job.excluded_app_ids)
            job.loaded_items = wishlist
            job.update(total=len(wishlist))
            job.creator_membership = {key: [catalog for catalog in value if catalog not in job.excluded_catalog_ids]
                                      for key, value in creator_membership.items() if key not in job.excluded_app_ids}
            for page in job.data.get("catalogs", {}).values():
                page["products"] = [item for item in page["products"] if item["app_id"] not in job.excluded_app_ids]
        if not wishlist and job.excluded_app_ids:
            job.update(state="complete", total=0, message="All titles have been removed from this comparison.")
            return
        if creator_request and not wishlist:
            job.loaded_items = ()
            job.catalog_warnings = list(catalog_warnings)
            job.update(state="complete", total=0, warnings=catalog_warnings,
                       message="No individual products found on this catalog page. Try Load more if available, or check the exact name.")
            return
        job.catalog_warnings = list(catalog_warnings)
        job.update(message="Getting exchange rates…")
        cache = SQLiteCache(self.data_directory / "cache.sqlite3")
        rates = CachedExchangeRateProvider(NbpExchangeRateProvider(client()), cache).get_rate_details(tuple(dict.fromkeys((*job.config.currencies, job.config.home.currency))))
        job.check_cancelled()
        warnings = list(catalog_warnings)
        if any(rate.cache_status == "stale cache" for rate in rates.values()):
            warnings.append("Exchange-rate refresh failed. Using stale cached rates; check their publication dates below.")
        rate_rows = []
        checked_at = datetime.now(timezone.utc).isoformat()
        for rate in rates.values():
            row = asdict(rate)
            cached_rate = cache.get_exchange_rate(rate.currency)
            row["checked_at_utc"] = checked_at
            row["retrieved_at_utc"] = (datetime.fromtimestamp(cached_rate.fetched_at, timezone.utc).isoformat()
                                       if cached_rate else None)
            rate_rows.append(row)
        order_messages = {
            "priority": "Comparing games in personal priority order…",
            "date_added": "Comparing newest wishlist additions first…",
            "name": "Loading game names to prepare alphabetical order…",
            "price": "Preparing baseline prices to load the cheapest primary offers first…",
            "discount": "Preparing baseline offers to load the largest discounts first…",
            "top_selling": "Comparing games in Steam's Top Selling order…",
            "release_date": "Comparing games in Steam's Release Date order…",
            "review_score": "Comparing games in Steam's Review Score order…",
        }
        if job.order in STEAM_WISHLIST_ORDERS and (job.request_app_ids is not None or job.identifier == "example"):
            order_messages[job.order] = "Comparing games in saved selection order…"
        job.update(state="running", rates=rate_rows, warnings=list(warnings),
                   message=("Comparing owned games by name…" if job.order == "name" else "Comparing owned games in Steam order…") if job.library else "Comparing catalog products…" if creator_request else order_messages[job.order])
        runner = AnalysisRunner(CachedBatchPriceService(SteamBatchProvider(steam_http, policy=self.batch_policy, check_cancelled=job.check_cancelled), cache), home=job.config.home, alternatives=job.config.alternatives)
        partial = False
        with cache.connection_scope():
            for progress in runner.run(
                wishlist,
                rates_to_baseline(rates, job.config.home.currency),
                order=job.order,
                preserve_order=job.previous_job_id is not None or (job.request_app_ids is not None and job.order not in {"price", "discount"}),
                offer_basis=job.offer_basis,
            ):
                job.check_cancelled()
                item = asdict(progress)
                item["manually_added"] = progress.app_id in job.added_app_ids
                if creator_request:
                    item["creator_ids"] = creator_membership.get(progress.app_id, [])
                item["source_summary"] = progress.source_summary
                if progress.skipped:
                    # Only controlled labels cross the web boundary; upstream errors
                    # may contain URLs, local information, or unexpected text.
                    item["skipped"]["reason"] = progress.skipped.category.label
                    partial |= progress.skipped.category.is_technical_failure
                job.append(item)
                if progress.skipped and progress.skipped.category is SkipCategory.NETWORK_ACCESS_DENIED:
                    job.update(state="failed", error=NETWORK_ACCESS_MESSAGE,
                               error_code="network_access_denied", message="Server network access blocked.")
                    return
        job.check_cancelled()
        if any(any(offer.get("status") in {"temporary_failure", "request_failure", "invalid_response", "region_mismatch"}
                       for offer in (item.get("best_offers") or {}).values()) for item in job.snapshot()["items"]):
            warnings.append("Some Steam best purchase offers could not be retrieved. Default game comparisons remain available.")
            job.update(warnings=warnings)
        noun = "products" if creator_request else "games"
        # Keep the emitted order even when new country metadata has different names.
        originals = {item.app_id: item for item in wishlist}
        with job.lock:
            job.loaded_items = tuple(originals[item["app_id"]] for item in job.data["items"])
            checked = len(job.loaded_items)
        job.update(state="partial" if partial else "complete", message=f"Checked {checked} {noun}.")
