"""Run one comparison using the services shared by the local web application."""

from __future__ import annotations

from collections.abc import Callable, Generator, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path
from typing import TYPE_CHECKING, Any

from . import results
from .analysis import AnalysisRunner
from .batching import BatchPolicy, CachedBatchPriceService, SteamBatchProvider
from .cache import SQLiteCache
from .child_discovery import ChildQueryCache
from .creators import CreatorCatalogService, CreatorSearchService
from .discovery import DiscoveryFailure, DiscoveryRequest, discover
from .exchange_rates import CachedExchangeRateProvider, NbpExchangeRateProvider
from .games import GameSearch
from .http_client import JsonHttpClient, UrllibJsonHttpClient
from .library_names import LibraryNames
from .models import ExchangeRate, SkipCategory
from .money import exact
from .request_policy import RequestGate, RetryingJsonHttpClient, RetryPolicy
from .steam_access import SteamClient


if TYPE_CHECKING:
    from .jobs import Job


PRICING_REQUESTS_PER_TURN = 6


class Cancelled(Exception):
    pass


def rates_to_baseline(rates: Mapping[str, ExchangeRate], currency: str) -> dict[str, Fraction]:
    """Keep the ratio exact until each converted price is rounded for display."""
    baseline = exact(rates[currency].rate_to_pln)
    return {key: exact(rate.rate_to_pln) / baseline for key, rate in rates.items()}


def _load_rates(job: Job, request: DiscoveryRequest, catalog_warnings: tuple[str, ...],
                client: JsonHttpClient, cache: SQLiteCache) -> dict[str, Fraction]:
    provider = CachedExchangeRateProvider(NbpExchangeRateProvider(client), cache)
    currencies = tuple(dict.fromkeys((*job.config.currencies, job.config.home.currency)))
    rates = provider.get_rate_details(currencies)
    job.check_cancelled()
    checked_at = datetime.now(timezone.utc)
    retrieved = {}
    for rate in rates.values():
        entry = cache.get_exchange_rate(rate.currency)
        if entry is not None:
            retrieved[rate.currency] = entry.fetched_at
    job.update(state="running", message=results.analysis_message(request),
               rates=results.rate_rows(rates.values(), retrieved, checked_at),
               warnings=results.rate_warnings(rates.values(), catalog_warnings))
    return rates_to_baseline(rates, job.config.home.currency)


class CancellableHttpClient:
    def __init__(self, upstream: JsonHttpClient, job: Job) -> None:
        self.upstream, self.job = upstream, job

    def get_json(self, url: str, headers: Mapping[str, str] | None = None) -> Any:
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
    has_waiters: Callable[[], bool]
    game_search: GameSearch | None = None
    child_queries: ChildQueryCache = field(default_factory=ChildQueryCache)
    library_names: LibraryNames = field(default_factory=LibraryNames)

    def __call__(self, job: Job) -> Generator[None]:
        request = job.discovery_request()

        def sleep(seconds: float) -> None:
            if job.cancel.wait(seconds):
                raise Cancelled()

        def client(gate: RequestGate | None = None) -> RetryingJsonHttpClient:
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
            job.update(**results.discovery_failure(result))
            return
        selection = job.publish_selection(result)
        if not selection.items:
            return

        job.update(message="Getting exchange rates…")
        cache = SQLiteCache(self.data_directory / "cache.sqlite3")
        rates = _load_rates(job, request, selection.warnings, client(), cache)

        prices = SteamBatchProvider(
            steam_http, policy=self.batch_policy, check_cancelled=job.check_cancelled,
            should_yield=lambda attempts: attempts >= PRICING_REQUESTS_PER_TURN and self.has_waiters(),
        )
        service = CachedBatchPriceService(prices, cache, game_search=self.game_search,
                                          child_queries=self.child_queries, library_names=self.library_names)
        runner = AnalysisRunner(service, home=job.config.home, alternatives=job.config.alternatives)
        partial = False
        steps = iter(runner.steps(
            selection.items, rates,
            order=request.order, preserve_order=request.preserve_order, offer_basis=job.offer_basis,
        ))
        while True:
            # Release the thread-local SQLite connection before suspending the job.
            with cache.connection_scope():
                for progress in steps:
                    if progress is None:
                        break
                    job.check_cancelled()
                    job.append(results.comparison_row(
                        progress, manually_added=progress.app_id in request.added_app_ids,
                        creator_ids=selection.memberships.get(progress.app_id, []) if request.creator_request else None,
                    ))
                    if progress.skipped:
                        partial |= progress.skipped.category.is_technical_failure
                        if progress.skipped.category is SkipCategory.NETWORK_ACCESS_DENIED:
                            job.update(**results.network_failure())
                            return
                else:
                    break
            yield
            job.check_cancelled()
        job.check_cancelled()
        job.finish_comparison(partial=partial)
