"""Resumable wishlist analysis orchestration independent from the CLI."""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, replace
from fractions import Fraction
from typing import TypeGuard

from .availability import StorefrontStatus, classify, free_listing
from .batching import CachedBatchPriceService
from .comparison import compare_game
from .configuration import ComparisonConfig, RegionConfig
from .money import displayed_amount
from .models import (
    DefaultPrice,
    GameComparison,
    PurchaseOffer,
    PriceStatus,
    SkipCategory,
    SkippedGame,
    WishlistItem,
    StorePrice,
)
from .product_identity import RegionalIdentity
from .price_service import CachedPriceService, PriceLookup
from .steam_access import SteamAccessError
from .storefront_evidence import StorefrontEvidence
from .offer_selection import primary_price

STEAM_WISHLIST_ORDERS = {"top_selling": 5, "release_date": 6, "review_score": 7}
WISHLIST_ORDERS = frozenset({"priority", "date_added", "name", "price", "discount", *STEAM_WISHLIST_ORDERS})


@dataclass(frozen=True)
class AnalysisProgress:
    index: int
    total: int
    app_id: str
    name: str
    comparison: GameComparison | None
    skipped: SkippedGame | None
    cache_hits: int
    stale_cache_hits: int
    live_requests: int
    is_free: bool = False
    developers: tuple[str, ...] | None = None
    publishers: tuple[str, ...] | None = None
    best_offer_comparison: GameComparison | None = None
    best_offers: dict[str, PurchaseOffer] | None = None
    metadata_source: str | None = None
    default_prices: dict[str, DefaultPrice] | None = None
    storefront_evidence: dict[str, StorefrontEvidence] | None = None
    regional_identity: dict[str, RegionalIdentity] | None = None
    storefront_status: dict[str, StorefrontStatus] | None = None
    claim_deadlines: dict[str, int] | None = None
    price_deadlines: dict[str, int] | None = None
    offer_deadlines: dict[str, int] | None = None
    play_deadlines: dict[str, int] | None = None

    @property
    def status(self) -> str:
        if self.comparison is not None:
            return "fair" if self.comparison.is_fair else "expensive"
        if self.skipped is not None:
            return self.skipped.reason
        raise AssertionError("progress has neither a comparison nor a skipped result")

    @property
    def source_summary(self) -> str:
        parts: list[str] = []
        if self.cache_hits:
            parts.append(f"cache {self.cache_hits}")
        if self.stale_cache_hits:
            parts.append(f"stale {self.stale_cache_hits}")
        if self.live_requests:
            parts.append(f"live {self.live_requests}")
        return ", ".join(parts)


def deduplicate_wishlist(items: Iterable[WishlistItem]) -> tuple[WishlistItem, ...]:
    unique: dict[str, WishlistItem] = {}
    for item in items:
        existing = unique.get(item.app_id)
        if existing is None:
            unique[item.app_id] = item
        else:
            unique[item.app_id] = WishlistItem(
                app_id=item.app_id,
                name=existing.name if existing.name is not None else item.name,
                date_added=(existing.date_added if existing.date_added is not None else item.date_added),
                priority=existing.priority if existing.priority is not None else item.priority,
            )
    return tuple(unique.values())


def order_wishlist_items(
    items: Sequence[WishlistItem], order: str
) -> tuple[WishlistItem, ...]:
    """Order items using metadata already supplied by Steam."""
    if order not in WISHLIST_ORDERS:
        raise ValueError(f"Unsupported wishlist order: {order!r}")
    indexed = tuple(enumerate(items))
    if order == "priority":
        key = lambda pair: (
            pair[1].priority is None,
            pair[1].priority if pair[1].priority is not None else 0,
            pair[0],
        )
    elif order == "date_added":
        key = lambda pair: (
            pair[1].date_added is None,
            -(pair[1].date_added if pair[1].date_added is not None else 0),
            pair[0],
        )
    elif order == "name":
        key = lambda pair: (
            pair[1].name is None,
            (pair[1].name or "").casefold(),
            pair[0],
        )
    else:
        return tuple(items)  # Already prepared by Steam or baseline acquisition data.
    return tuple(item for _, item in sorted(indexed, key=key))


type PriceService = CachedPriceService | CachedBatchPriceService


def _supports_batches(service: PriceService) -> TypeGuard[CachedBatchPriceService]:
    return hasattr(service, "prepare")


class AnalysisRunner:
    def __init__(
        self,
        price_service: PriceService,
        *,
        home: RegionConfig,
        alternatives: Sequence[RegionConfig],
    ) -> None:
        config = ComparisonConfig(home=home, alternatives=tuple(alternatives))
        self._price_service = price_service
        self._home = config.home
        self._alternatives = config.alternatives

    def run(
        self,
        wishlist: Sequence[WishlistItem],
        rates_to_home: Mapping[str, float | Fraction],
        *,
        order: str = "priority",
        preserve_order: bool = False,
        offer_basis: str = "game",
    ) -> Iterator[AnalysisProgress]:
        for progress in self.steps(wishlist, rates_to_home, order=order, preserve_order=preserve_order,
                                   offer_basis=offer_basis):
            if progress is not None:
                yield progress

    def steps(
        self,
        wishlist: Sequence[WishlistItem],
        rates_to_home: Mapping[str, float | Fraction],
        *,
        order: str = "priority",
        preserve_order: bool = False,
        offer_basis: str = "game",
    ) -> Iterator[AnalysisProgress | None]:
        """Stream rows and optional scheduling checkpoints for the web worker."""
        if order not in WISHLIST_ORDERS:
            raise ValueError(f"Unsupported wishlist order: {order!r}")
        if offer_basis not in ("game", "best"):
            raise ValueError("Unsupported offer basis")
        if _supports_batches(self._price_service):
            yield from self._run_batched(
                self._price_service, wishlist, rates_to_home, order, preserve_order, offer_basis,
            )
            return
        if order in {"price", "discount"} and not preserve_order:
            raise ValueError("Price and discount loading require the batch price service")
        prepared = (tuple((item, None, None) for item in wishlist) if preserve_order
                    else self._prepare_wishlist(wishlist, order))
        total = len(prepared)
        for index, (item, home_lookup, home_error) in enumerate(prepared, start=1):
            yield self._analyze_game(
                index,
                total,
                item,
                rates_to_home,
                home_lookup=home_lookup,
                home_error=home_error,
            )

    def _run_batched(self, service: CachedBatchPriceService, wishlist: Sequence[WishlistItem],
                     rates: Mapping[str, float | Fraction], order: str, preserve_order: bool = False,
                     offer_basis: str = "game") -> Iterator[AnalysisProgress | None]:
        regions = (self._home, *self._alternatives)
        prefix_requests = 0
        wishlist = deduplicate_wishlist(wishlist)
        service.selected_ids = {item.app_id for item in wishlist}
        if order == "name" and not preserve_order:
            started = service.provider.attempts
            yield from service.prepare_metadata([item.app_id for item in wishlist], self._home)
            prefix_requests = service.provider.attempts - started
            wishlist = tuple(replace(item, name=service.metadata.get((item.app_id, self._home.region), {}).get("name") or item.name)
                             for item in wishlist)
        ordered = wishlist if preserve_order else order_wishlist_items(wishlist, order)
        if order in {"price", "discount"} and not preserve_order:
            started = service.provider.attempts
            yield from service.prepare_baseline([item.app_id for item in wishlist], self._home, self._alternatives)
            prefix_requests += service.provider.attempts - started

            def loading_key(item: WishlistItem) -> tuple[bool, float]:
                service.provider.check()
                try:
                    result = service.get_regional_price(item.app_id, self._home.region, self._home.currency).result
                except SteamAccessError:
                    result = None
                default = result.price.to_fields() if result and result.price else None
                offer = service.best_offers(item.app_id, (self._home,))[self._home.region]
                facts = service.effective_evidence(item.app_id, self._home.region)
                free_game = default is None and free_listing(facts, service.clock())
                price = None if free_game else primary_price(default, offer, offer_basis)
                value = None
                if price:
                    value = price["amount"] if order == "price" else price.get("discount_percent")
                if value is not None and order == "price":
                    value = displayed_amount(value, self._home.currency)
                if value is None and order == "price" and free_game:
                    value = 0
                return (value is None, (-value if order == "discount" else value) if value is not None else 0)
            ordered = tuple(sorted(wishlist, key=loading_key))
        for offset in range(0, len(ordered), service.window_size):
            window = ordered[offset:offset + service.window_size]
            yield from service.prepare_steps([item.app_id for item in window], regions)
            requests = service.window_requests + prefix_requests
            prefix_requests = 0
            for position, item in enumerate(window):
                service.provider.check()
                progress = self._analyze_game(offset + position + 1, len(ordered), item, rates)
                evidence = {r.region: service.effective_evidence(item.app_id, r.region) for r in regions}
                deadlines = {country: end for country, facts in evidence.items()
                             if (end := facts.claim_deadline) is not None}
                price_deadlines = {country: end for country, facts in evidence.items()
                                   if (end := facts.quote.event_at) is not None}
                offer_deadlines = {country: end for country, facts in evidence.items()
                                   if (end := facts.offer.event_at) is not None}
                offers = service.best_offers(item.app_id, regions)
                defaults: dict[str, DefaultPrice] = {}
                for region in regions:
                    try:
                        lookup = service.get_regional_price(item.app_id, region.region, region.currency)
                        if lookup.result.price:
                            fields = lookup.result.price.to_fields()
                            fields["source"] = lookup.source
                            defaults[region.region] = fields
                    except SteamAccessError:
                        pass  # Existing progress/offer status retains the failure.
                for region in regions:
                    offer = offers[region.region]
                    factor = 1 if region.region == self._home.region else rates[region.currency]
                    offer["rate_to_home"] = float(factor)
                    if offer.get("price"):
                        offer["amount_in_home"] = displayed_amount(
                            offer["price"]["amount"], self._home.currency, factor
                        )
                    if (progress.comparison is None or deadlines or price_deadlines) and region.region in defaults:
                        # Partial rows can still be completed by selecting a package.
                        price = defaults[region.region]
                        price["amount_in_home"] = displayed_amount(price["amount"], self._home.currency, factor)
                checked_at = service.clock()
                statuses = {country: classify(facts, defaults.get(country), offers[country], checked_at)
                            for country, facts in evidence.items()}
                play_deadlines = {country: end for country, facts in evidence.items()
                                  if statuses[country]["play_access"] == "temporary_play"
                                  and (end := facts.listing.event_at) is not None}
                free = {country for country, status in statuses.items()
                        if status["game"]["pricing"] == "free_listing"}
                best = None
                if not free and all(offers[r.region].get("status") == "available" for r in regions):
                    prices = [StorePrice(**offers[r.region]["price"]) for r in regions]
                    best = compare_game(item.app_id, progress.name, prices[0], prices[1:], rates)
                metadata = next((entry for r in regions
                                 if (entry := service.metadata.get((item.app_id, r.region))) and entry.get("name")), None)
                name = service.display_names.get(item.app_id) or (metadata.get("name") if metadata else None) or progress.name
                # Attribute shared physical requests once, to the window's first row.
                yield replace(progress, live_requests=requests if position == 0 else 0,
                    regional_identity={r.region: identity for r in regions
                                       if (identity := service.identities.get((item.app_id, r.region)))} or None,
                    storefront_status=statuses, is_free=len(free) == len(regions), play_deadlines=play_deadlines or None,
                    best_offer_comparison=best, best_offers=offers,
                    default_prices=defaults, storefront_evidence=evidence, claim_deadlines=deadlines or None,
                    price_deadlines=price_deadlines or None, offer_deadlines=offer_deadlines or None,
                    metadata_source=metadata.get("source") if metadata else None,
                    name=name, skipped=replace(progress.skipped, name=name) if progress.skipped else None,
                    developers=tuple(metadata["developers"]) if metadata else progress.developers,
                    publishers=tuple(metadata["publishers"]) if metadata else progress.publishers)

    def _prepare_wishlist(
        self,
        wishlist: Sequence[WishlistItem],
        order: str,
    ) -> tuple[tuple[WishlistItem, PriceLookup | None, SteamAccessError | None], ...]:
        if order not in WISHLIST_ORDERS:
            raise ValueError(f"Unsupported wishlist order: {order!r}")
        if order != "name" or all(item.name is not None for item in wishlist):
            return tuple(
                (item, None, None)
                for item in order_wishlist_items(wishlist, order)
            )

        prepared: list[tuple[WishlistItem, PriceLookup | None, SteamAccessError | None]] = []
        for item in wishlist:
            if item.name is not None:
                prepared.append((item, None, None))
                continue
            try:
                lookup = self._price_service.get_regional_price(
                    item.app_id,
                    self._home.region,
                    self._home.currency,
                )
            except SteamAccessError as exc:
                if exc.category is SkipCategory.NETWORK_ACCESS_DENIED:
                    # Alphabetical prefetch must not repeat a server-wide denial for every game.
                    raise
                prepared.append((item, None, exc))
                continue
            display_name = lookup.result.game_name or f"App {item.app_id}"
            prepared.append((replace(item, name=display_name), lookup, None))
        return tuple(
            sorted(
                prepared,
                key=lambda entry: (entry[0].name or "").casefold(),
            )
        )

    def _analyze_game(
        self,
        index: int,
        total: int,
        item: WishlistItem,
        rates_to_home: Mapping[str, float | Fraction],
        *,
        home_lookup: PriceLookup | None = None,
        home_error: SteamAccessError | None = None,
    ) -> AnalysisProgress:
        lookups: list[PriceLookup] = []
        display_name = item.name or f"App {item.app_id}"

        if home_error is not None:
            return self._skipped_from_error(
                index, total, item.app_id, display_name, home_error, lookups
            )
        if home_lookup is None:
            try:
                home_lookup = self._price_service.get_regional_price(
                    item.app_id,
                    self._home.region,
                    self._home.currency,
                )
            except SteamAccessError as exc:
                return self._skipped_from_error(
                    index, total, item.app_id, display_name, exc, lookups
                )
        lookups.append(home_lookup)

        home_result = home_lookup.result
        if home_result.game_name:
            display_name = home_result.game_name
        if home_result.status is not PriceStatus.AVAILABLE:
            return self._skipped(
                index,
                total,
                item.app_id,
                display_name,
                home_result.detail or f"No {self._home.currency} regional price.",
                self._category_for_status(home_result.status),
                self._home.region,
                False,
                lookups,
            )

        alternative_prices = []
        for alternative in self._alternatives:
            try:
                lookup = self._price_service.get_regional_price(
                    item.app_id,
                    alternative.region,
                    alternative.currency,
                )
            except SteamAccessError as exc:
                return self._skipped_from_error(
                    index, total, item.app_id, display_name, exc, lookups
                )
            lookups.append(lookup)
            if lookup.result.status is not PriceStatus.AVAILABLE:
                return self._skipped(
                    index,
                    total,
                    item.app_id,
                    display_name,
                    lookup.result.detail
                    or f"No {alternative.currency} regional price.",
                    self._category_for_status(lookup.result.status),
                    alternative.region,
                    False,
                    lookups,
                )
            assert lookup.result.price is not None
            alternative_prices.append(replace(lookup.result.price, source=lookup.source))

        assert home_result.price is not None
        comparison = compare_game(
            item.app_id,
            display_name,
            replace(home_result.price, source=home_lookup.source),
            alternative_prices,
            rates_to_home,
        )
        cache_hits, stale_hits, live_requests = self._source_counts(lookups)
        return AnalysisProgress(
            index,
            total,
            item.app_id,
            display_name,
            comparison,
            None,
            cache_hits,
            stale_hits,
            live_requests,
            developers=next((lookup.result.developers for lookup in lookups if lookup.result.developers is not None), None),
            publishers=next((lookup.result.publishers for lookup in lookups if lookup.result.publishers is not None), None),
        )

    def _skipped(
        self,
        index: int,
        total: int,
        app_id: str,
        name: str,
        reason: str,
        category: SkipCategory,
        region: str | None,
        retryable: bool,
        lookups: Sequence[PriceLookup],
    ) -> AnalysisProgress:
        cache_hits, stale_hits, live_requests = self._source_counts(lookups)
        return AnalysisProgress(
            index,
            total,
            app_id,
            name,
            None,
            SkippedGame(app_id, name, reason, category, region, retryable),
            cache_hits,
            stale_hits,
            live_requests,
            any(lookup.result.is_free is True for lookup in lookups),
            next((lookup.result.developers for lookup in lookups if lookup.result.developers is not None), None),
            next((lookup.result.publishers for lookup in lookups if lookup.result.publishers is not None), None),
        )

    def _skipped_from_error(
        self,
        index: int,
        total: int,
        app_id: str,
        name: str,
        error: SteamAccessError,
        lookups: Sequence[PriceLookup],
    ) -> AnalysisProgress:
        return self._skipped(
            index,
            total,
            app_id,
            name,
            str(error),
            error.category,
            error.region,
            error.retryable,
            lookups,
        )

    @staticmethod
    def _category_for_status(status: PriceStatus) -> SkipCategory:
        if status is PriceStatus.NO_REGIONAL_PRICE:
            return SkipCategory.NO_REGIONAL_PRICE
        if status is PriceStatus.APP_UNAVAILABLE:
            return SkipCategory.APP_UNAVAILABLE
        raise ValueError(f"Available status cannot be converted to a skip category: {status}")

    @staticmethod
    def _source_counts(lookups: Sequence[PriceLookup]) -> tuple[int, int, int]:
        return (
            sum(lookup.source == "cache" for lookup in lookups),
            sum(lookup.source == "stale cache" for lookup in lookups),
            sum(lookup.source == "live" for lookup in lookups),
        )
