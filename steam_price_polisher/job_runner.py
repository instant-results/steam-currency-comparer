"""Run one comparison using the services shared by the local web application."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path

from .analysis import AnalysisRunner, STEAM_WISHLIST_ORDERS
from .batching import BatchPolicy, CachedBatchPriceService, SteamBatchProvider
from .cache import SQLiteCache
from .creators import CreatorCatalogService, CreatorSearchService
from .discovery import DiscoveryFailure, discover
from .exchange_rates import CachedExchangeRateProvider, NbpExchangeRateProvider
from .http_client import NETWORK_ACCESS_MESSAGE, UrllibJsonHttpClient
from .models import ExchangeRate, SkipCategory
from .money import exact
from .request_policy import RequestGate, RetryingJsonHttpClient, RetryPolicy
from .steam_access import SteamClient


class Cancelled(Exception):
    pass


def rates_to_baseline(rates: Mapping[str, ExchangeRate], currency: str) -> dict[str, Fraction]:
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
        request = job.discovery_request()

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
        if request.creator_request and request.previous is None:
            job.update(message="Loading catalog…")
        result = discover(
            request, steam=steam, client=lambda: client(self.gate), catalogs=self.catalogs,
            creator_search=self.creator_search, max_games=self.max_games,
            has_api_key=bool(self.api_key), check_cancelled=job.check_cancelled,
        )
        if isinstance(result, DiscoveryFailure):
            job.update(state="failed", **{k: v for k, v in asdict(result).items() if v is not None})
            return
        selection = job.publish_selection(result)
        if not selection.items:
            return

        wishlist = selection.items
        creator_request = request.creator_request
        creator_membership = selection.memberships
        catalog_warnings = selection.warnings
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
