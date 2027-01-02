"""Bounded multi-game retrieval; prices and Steam-selected offers stay separate.

StoreBrowse has one country context, not a list of currencies. All calls use the
same paced/retrying client as other Steam traffic. No size-specific fast path.
"""
import json
import re
import time
from collections.abc import Callable, Iterable, Iterator, Sequence
from contextlib import nullcontext
from typing import Literal, TypedDict, overload
from dataclasses import asdict, dataclass, replace
from urllib.parse import urlencode

from .availability import claim_price, free_listing
from .cache import PriceCacheEntry, SQLiteCache
from .cache_policy import (
    CONFLICT, CREDITS, Lifetime, listing_policy, matching_sale_end, offer_lifetime, price_conflicts, price_lifetime,
)
from .child_discovery import ChildListings, ChildQueryCache, PAGE_SIZE, parse_page, query_url
from .configuration import RegionConfig
from .event_log import emit
from .games import GameSearch
from .http_client import HttpClientError, JsonHttpClient, NETWORK_ACCESS_MESSAGE
from .library_names import LibraryNames, has_gap, names_url
from .models import GameMetadata, PriceStatus, PurchaseOffer, QuoteEvidence, RegionalPriceResult, SkipCategory, StorePrice
from .price_service import PriceLookup
from .product_identity import (
    RegionalIdentity, confirms_destination, link_sources, matches_listing, needs_counterpart,
    override_candidate, verify_counterpart,
)
from .storefront_evidence import (
    ListingEvidence, Observation, OfferEvidence, StorefrontEvidence,
    discount_details, listing_evidence, offer_evidence,
)
from .steam_access import (SteamClient, SteamAccessError, SteamProtocolError,
                           SteamTemporaryError, SteamRequestError)


@dataclass(frozen=True)
class BatchPolicy:
    metadata_size: int = 100
    price_size: int = 100
    url_bytes: int = 6000
    recovery_calls: int = 7
    attempt_budget: int = 21

    def __post_init__(self) -> None:
        if any(type(value) is not int or value < 1 for value in asdict(self).values()):
            raise ValueError("Batch limits must be positive integers")


def price_url(ids: Sequence[str], country: str) -> str:
    return 'https://store.steampowered.com/api/appdetails?' + urlencode({
        'appids': ','.join(ids), 'cc': country, 'filters': 'price_overview', 'l': 'english'})


def browse_url(ids: Sequence[str], country: str) -> str:
    return 'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?' + urlencode({
        'input_json': json.dumps({'ids': [{'appid': int(value)} for value in ids],
            'context': {'country_code': country.upper(), 'language': 'english'},
            'data_request': {'include_basic_info': True, 'include_best_purchase_option': True}},
            separators=(',', ':'))})


def plan_batches(ids: Iterable[str], make_url: Callable[[Sequence[str]], str], maximum: int,
                 url_bytes: int) -> Iterator[tuple[str, ...]]:
    """Stable deduplication with the actual fully encoded request length."""
    batch: list[str] = []
    for app_id in dict.fromkeys(str(value) for value in ids):
        if not re.fullmatch(r'[0-9]{1,12}', app_id):
            raise ValueError('Invalid app ID')
        candidate = [*batch, app_id]
        if batch and (len(candidate) > maximum or len(make_url(candidate).encode('ascii')) > url_bytes):
            yield tuple(batch)
            batch = []
        batch.append(app_id)
        if len(make_url(batch).encode('ascii')) > url_bytes:
            raise ValueError('One item exceeds the encoded URL budget')
    if batch:
        yield tuple(batch)


def protocol(app_id: str, country: str) -> SteamProtocolError:
    return SteamProtocolError('Invalid or incomplete Steam batch response', app_id=app_id, region=country)


def request_error(exc: HttpClientError, app_id: str, country: str) -> SteamAccessError:
    if exc.network_access_denied:
        return SteamAccessError(NETWORK_ACCESS_MESSAGE, app_id=app_id, region=country,
                                category=SkipCategory.NETWORK_ACCESS_DENIED, retryable=False)
    kind = SteamProtocolError if exc.invalid_response else SteamTemporaryError if exc.transient else SteamRequestError
    return kind('Steam batch request failed', app_id=app_id, region=country)


def regular_discount(base: float | None, current: float, reported: object) -> float | None:
    return discount_details(base, current, reported)[0]


def normalize_discount(price: StorePrice) -> StorePrice:
    reported = None if price.discount_calculated else price.discount_percent
    discount, calculated = discount_details(price.base_amount, price.amount, reported)
    return replace(price, discount_percent=discount, discount_calculated=calculated)


type PriceBatch = dict[str, RegionalPriceResult | SteamAccessError]


class BrowseItem(TypedDict):
    metadata: GameMetadata | None
    offer: PurchaseOffer
    listing: ListingEvidence
    offer_evidence: OfferEvidence


type BrowseBatch = dict[str, BrowseItem | SteamAccessError]


def parse_prices(payload: object, ids: Sequence[str], country: str, currency: str) -> PriceBatch:
    output: PriceBatch = {}
    for app_id in ids:
        try:
            result = SteamClient.parse_regional_price(payload, app_id, country, currency, price_only=True)
            if result.price and result.price.base_amount is not None:
                result = replace(result, price=normalize_discount(result.price))
            output[app_id] = replace(result, developers=None, publishers=None, is_free=None)
        except SteamAccessError as exc:
            output[app_id] = exc
    return output


def _cents(value: object) -> str | int | None:
    if isinstance(value, str) and re.fullmatch(r'[0-9]{1,14}', value):
        return value
    if type(value) is int and 0 <= value < 10**14:
        return value
    return None


def parse_offer(option: object, country: str, currency: str) -> PurchaseOffer:
    return _parse_offer(option, country, currency)[0]


def _parse_offer(option: object, country: str, currency: str) -> tuple[PurchaseOffer, OfferEvidence]:
    if option is None:
        return {'status': 'unavailable'}, OfferEvidence('missing')
    if not isinstance(option, dict):
        return {'status': 'invalid_response'}, OfferEvidence('invalid_response')
    try:
        package, bundle = option.get('packageid', 0), option.get('bundleid', 0)
        if (type(package) is not int or type(bundle) is not int or
                (package > 0) == (bundle > 0) or min(package, bundle) < 0):
            raise ValueError('Invalid offer identity')
        name = option.get('purchase_option_name')
        if not isinstance(name, str) or not name.strip():
            raise ValueError('Missing offer name')
        kind: Literal['bundle', 'package'] = 'bundle' if bundle else 'package'
        original = _cents(option.get('original_price_in_cents'))
        final = _cents(option.get('final_price_in_cents'))
        evidence = offer_evidence(option, kind, bundle or package, name, original, final)
        if option.get('recurrence_info'):
            return {'status': 'subscription_unsupported'}, evidence
        if final is None:
            raise ValueError('Invalid money')
        amount = int(final) / 100
        base = discount = None
        calculated = False
        # Bundles' reference can mean component savings, not a regular bundle price.
        # Compliance/display reference prices are never our regular-price baseline.
        if not bundle and not option.get('hide_discount_pct_for_compliance') and not option.get('price_cannot_be_displayed_as_discount'):
            if option.get('original_price_in_cents') is not None:
                if original is None:
                    raise ValueError('Invalid money')
                base = int(original) / 100
                if base < amount:
                    raise ValueError('Invalid regular price')
                discount, calculated = discount_details(base, amount, option.get('discount_pct'))
            elif not option.get('discount_pct') and not option.get('active_discounts'):
                base, discount = amount, 0
        return {'status': 'available', 'kind': kind,
                'id': bundle or package, 'name': name,
                'must_purchase_as_set': bool(option.get('must_purchase_as_set')),
                'currency_basis': 'requested storefront; currency code not supplied by Steam',
                'price': StorePrice(country, currency, amount, base, discount, discount_calculated=calculated).to_fields()}, evidence
    except (ValueError, TypeError):
        return {'status': 'invalid_response'}, OfferEvidence('invalid_response')


def parse_browse(payload: object, ids: Sequence[str], country: str, currency: str) -> BrowseBatch:
    raw = payload.get('response', {}).get('store_items') if isinstance(payload, dict) and isinstance(payload.get('response'), dict) else None
    if not isinstance(raw, list):
        return {app_id: protocol(app_id, country) for app_id in ids}
    indexed, duplicates = {}, set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        app_id = str(item.get('id'))
        if app_id not in ids:
            continue  # Never associate an unexpected item by position.
        if app_id in indexed:
            duplicates.add(app_id)
        indexed[app_id] = item
    output: BrowseBatch = {}
    for app_id in ids:
        item = indexed.get(app_id)
        if not item or app_id in duplicates:
            output[app_id] = protocol(app_id, country)
            continue
        item_type = item.get('item_type', 0)
        if type(item_type) is not int or item_type != 0:
            output[app_id] = protocol(app_id, country)
            continue
        success = item.get('success')
        if type(success) is not int or success not in {1, 15}:
            output[app_id] = protocol(app_id, country)
            continue
        # A denied item can omit appid. Never attach a conflicting product's flags.
        if success == 1 or 'appid' in item:
            if type(item.get('appid')) is not int or item['appid'] != int(app_id):
                output[app_id] = protocol(app_id, country)
                continue
        listing = listing_evidence(item, success)
        if success != 1:
            output[app_id] = {'metadata': None, 'offer': {'status': 'unavailable'},
                              'listing': listing, 'offer_evidence': OfferEvidence('access_denied')}
            continue
        basic, name = item.get('basic_info', {}), item.get('name')
        if not isinstance(basic, dict) or not isinstance(name, str) or not name:
            output[app_id] = protocol(app_id, country)
            continue
        try:
            metadata: GameMetadata = {'name': name}
            if listing.is_free is not None:
                metadata['is_free'] = listing.is_free
            elif 'is_free' in item:
                raise ValueError('Invalid free status')
            for key in ('developers', 'publishers'):
                values = basic.get(key, [])
                if not isinstance(values, list) or any(not isinstance(v, dict) or not isinstance(v.get('name'), str) for v in values):
                    raise ValueError('Invalid credits')
                metadata[key] = list(dict.fromkeys(v['name'].strip() for v in values if v['name'].strip()))
            offer, evidence = _parse_offer(item.get('best_purchase_option'), country, currency)
            output[app_id] = {'metadata': metadata, 'offer': offer,
                              'listing': listing, 'offer_evidence': evidence}
        except ValueError:
            output[app_id] = protocol(app_id, country)
    return output


class SteamBatchProvider:
    def __init__(self, http: JsonHttpClient, *, policy: BatchPolicy = BatchPolicy(),
                 check_cancelled: Callable[[], None] = lambda: None,
                 should_yield: Callable[[int], bool] = lambda _: False) -> None:
        self.http, self.policy, self.check = http, policy, check_cancelled
        self.logical_calls = 0
        self.should_yield = should_yield
        self.turn_start = self.attempts

    @property
    def attempts(self) -> int:
        return getattr(self.http, 'attempts', self.logical_calls)

    def discover_children(self, ids: Sequence[str], country: str,
                          recheck: Callable[[Sequence[str]], set[str]]) -> Iterator[tuple[tuple[str, ...], ChildListings] | None]:
        """Only publish complete batches. Never infer absence from a failed page."""
        def builder(batch: Sequence[str]) -> str:
            # Reserve enough space for the largest permitted page offset.
            return query_url(batch, country, (self.policy.recovery_calls - 1) * PAGE_SIZE)

        eligible = (key for key in ids if len(builder([key])) <= self.policy.url_bytes)
        resumed = False
        for batch in plan_batches(eligible, builder, self.policy.metadata_size, self.policy.url_bytes):
            found: ChildListings = {}
            total = None
            before = self.attempts
            for _ in range(self.policy.recovery_calls):
                self.check()
                if self.should_yield(self.attempts - self.turn_start):
                    yield None
                    self.check()
                    self.turn_start = self.attempts
                    resumed = True
                if resumed:
                    known = recheck(batch)
                    if len(known) == len(batch):
                        break
                    # Keep pagination stable once a page has arrived.
                    if not found:
                        batch = tuple(key for key in batch if key not in known)
                budget = self.policy.attempt_budget - (self.attempts - before)
                if budget <= 0:
                    break
                context = self.http.limit_attempts(budget) if hasattr(self.http, 'limit_attempts') else nullcontext()
                try:
                    with context:
                        self.logical_calls += 1
                        payload = self.http.get_json(query_url(batch, country, len(found)))
                except HttpClientError as exc:
                    self.check()
                    if exc.network_access_denied:
                        raise request_error(exc, batch[0], country) from exc
                    if exc.status_code == 429:
                        return
                    break
                self.check()
                page = parse_page(payload, batch, len(found))
                if page is None:
                    break
                reported, children = page
                if (total is not None and total != reported) or found.keys() & children.keys():
                    break
                total = reported
                found.update(children)
                if len(found) == total:
                    yield batch, found
                    break
                if total > PAGE_SIZE * self.policy.recovery_calls:
                    break

    @overload
    def fetch(self, kind: Literal["prices"], ids: Sequence[str], country: str, currency: str,
              recheck: Callable[[str], bool] | None = None) -> Iterator[PriceBatch | None]: ...

    @overload
    def fetch(self, kind: Literal["browse"], ids: Sequence[str], country: str, currency: str,
              recheck: Callable[[str], bool] | None = None) -> Iterator[BrowseBatch | None]: ...

    def fetch(self, kind: Literal["prices", "browse"], ids: Sequence[str], country: str,
              currency: str, recheck: Callable[[str], bool] | None = None) -> Iterator[PriceBatch | BrowseBatch | None]:
        """Yield a checkpoint before more live work. Keep recovery and retries atomic."""
        builder = price_url if kind == 'prices' else browse_url
        size = self.policy.price_size if kind == 'prices' else self.policy.metadata_size
        resumed = False
        for batch in plan_batches(ids, lambda values: builder(values, country), size, self.policy.url_bytes):
            if self.should_yield(self.attempts - self.turn_start):
                yield None
                self.check()
                self.turn_start = self.attempts
                resumed = True
            # Recheck the remaining batches planned before the first suspension.
            if resumed and recheck is not None:
                batch = tuple(value for value in batch if recheck(value))
                if not batch:
                    continue
            remaining = [self.policy.recovery_calls]
            context = self.http.limit_attempts(self.policy.attempt_budget) if hasattr(self.http, 'limit_attempts') else nullcontext()
            with context:
                result: PriceBatch | BrowseBatch
                if kind == 'prices':
                    result = self._recover(batch, country, currency, builder, parse_prices, remaining)
                else:
                    result = self._recover(batch, country, currency, builder, parse_browse, remaining)
            yield result  # Persist completed siblings before moving to the next batch.

    def _recover[T](self, ids: tuple[str, ...], country: str, currency: str,
                    builder: Callable[[Sequence[str], str], str],
                    parser: Callable[[object, Sequence[str], str, str], dict[str, T | SteamAccessError]],
                    remaining: list[int]) -> dict[str, T | SteamAccessError]:
        self.check()
        if remaining[0] <= 0:
            return {value: protocol(value, country) for value in ids}
        remaining[0] -= 1
        self.logical_calls += 1
        started = time.monotonic()
        try:
            payload = self.http.get_json(builder(ids, country))
            self.check()
            results = parser(payload, ids, country, currency)
        except HttpClientError as exc:
            if exc.network_access_denied:
                raise request_error(exc, ids[0], country) from exc
            # Never split throttling, exhausted transient retries, TLS or permission errors.
            split = not exc.transient and not exc.tls_error and (exc.status_code in {400, 414} or exc.invalid_response)
            results = {value: request_error(exc, value, country) for value in ids}
            if not split:
                return results
        unresolved = [value for value in ids if isinstance(results[value], SteamProtocolError)]
        # 400/414 are request errors; they also qualify for shrinking.
        if 'split' in locals() and split:
            unresolved = list(ids)
        if len(ids) > 1 and unresolved and remaining[0] > 0:
            middle = max(1, len(unresolved) // 2)
            for child in (unresolved[:middle], unresolved[middle:]):
                if child:
                    results.update(self._recover(tuple(child), country, currency, builder, parser, remaining))
        emit('batch_completed', total=len(ids), checked=sum(not isinstance(v, SteamAccessError) for v in results.values()),
             duration_ms=(time.monotonic() - started) * 1000)
        return results


type CacheKey = tuple[str, str]
type LookupResult = PriceLookup | SteamAccessError


class CachedBatchPriceService:
    """Job-local prepared windows over independently timestamped shared caches."""
    def __init__(self, provider: SteamBatchProvider, cache: SQLiteCache, *,
                 clock: Callable[[], float] = time.time, metadata_ttl: float = CREDITS.fresh,
                 match_parents: bool = True, game_search: GameSearch | None = None,
                 child_queries: ChildQueryCache | None = None,
                 library_names: LibraryNames | None = None) -> None:
        self.library_names = library_names
        self.display_names: dict[str, str] = {}
        self.child_queries = child_queries or ChildQueryCache()
        self.game_search = game_search
        self.match_parents = match_parents
        self.identities: dict[CacheKey, RegionalIdentity] = {}
        self.selected_ids: set[str] = set()
        self.provider, self.cache, self.clock = provider, cache, clock
        self.credits = Lifetime(metadata_ttl, CREDITS.max_age)
        self.window_size = provider.policy.price_size
        self.lookups: dict[CacheKey, LookupResult] = {}
        self.metadata: dict[CacheKey, GameMetadata] = {}
        self.offers: dict[CacheKey, PurchaseOffer] = {}
        self.window_requests = 0
        self.prefetched_lookups: dict[CacheKey, LookupResult] = {}
        self._evidence: dict[CacheKey, StorefrontEvidence] = {}

    def storefront_evidence(self, app_id: str, country: str) -> StorefrontEvidence:
        """Return the prepared observations even when a price lookup would raise."""
        return self._evidence[app_id, country]

    def _record(self, app_id: str, region: RegionConfig) -> StorefrontEvidence:
        key = (app_id, region.region)
        if key not in self._evidence or self._evidence[key].expected_currency != region.currency:
            self._evidence[key] = StorefrontEvidence(*key, region.currency)
        return self._evidence[key]

    def effective_id(self, app_id: str, country: str) -> str:
        identity = self.identities.get((app_id, country))
        return identity.target_app_id if identity and identity.substitutes else app_id

    def effective_evidence(self, app_id: str, country: str) -> StorefrontEvidence:
        return self.storefront_evidence(self.effective_id(app_id, country), country)

    def prepare_baseline(self, ids: Sequence[str], region: RegionConfig,
                         alternatives: Sequence[RegionConfig] = ()) -> Iterator[None]:
        """Resolve restricted baselines before freezing the global loading order."""
        self.lookups = {}
        yield from self._prepare_raw(ids, (region,))
        if self.match_parents:
            restricted = [app_id for app_id in ids
                          if needs_counterpart(self._evidence[app_id, region.region], self.clock())]
            if restricted:
                for other in alternatives:
                    self.provider.check()
                    yield from self.prepare_metadata(restricted, other, listing_only=True)
        yield from self._resolve(ids, region, (region, *alternatives))
        self.prefetched_lookups = dict(self.lookups)

    def prepare_metadata(self, ids: Sequence[str], region: RegionConfig, *,
                         listing_only: bool = False) -> Iterator[None]:
        stale: dict[str, PurchaseOffer] = {}

        def missing(app_id: str) -> bool:
            key = (app_id, region.region)
            if key in self.prefetched_lookups:
                return False
            meta = self.cache.get_observation('metadata', *key)
            offer = self.cache.get_observation('offer', *key)
            record = self._record(app_id, region)
            now = self.clock()
            listing: Observation[ListingEvidence] = Observation()
            selected: Observation[OfferEvidence] = Observation()
            if meta:
                policy, boundary = listing_policy(meta.evidence, app_id, meta.fetched_at)
                listing = Observation[ListingEvidence].observed(
                    meta.evidence, meta.fetched_at, policy, cached_at=now,
                    claim_ends=meta.claim_ends, event_at=boundary)
                credits_at = meta.payload.get('credits_observed_at', meta.fetched_at)
                if self.credits.reusable(credits_at, now, fallback=True):
                    self.metadata[key] = {**meta.payload, 'credits_observed_at': credits_at,
                                          'source': 'cache' if self.credits.reusable(credits_at, now) else 'stale cache'}
                else:
                    self.metadata.pop(key, None)
            if offer and offer.payload.get('currency') == region.currency:
                selected = Observation[OfferEvidence].observed(
                    offer.evidence, offer.fetched_at, offer_lifetime(offer.evidence),
                    cached_at=now, claim_ends=offer.claim_ends,
                    event_at=offer.evidence.discount_ends if offer.evidence else None)
                if selected.can_fallback(now):
                    stale[app_id] = offer.payload
            lookup = self.lookups.get(key)
            if (isinstance(lookup, PriceLookup) and listing.can_fallback(now)
                    and price_conflicts(lookup.result, listing.value, selected.value)):
                listing = listing.shortened(CONFLICT, cached_at=now)
            self._evidence[key] = record.with_browse(listing, selected)
            if offer and selected.origin == 'cache':
                self.offers[key] = {**offer.payload, 'source': 'cache'}
            else:
                self.offers.pop(key, None)
            return listing.origin != 'cache' or (not listing_only and key not in self.offers)

        pending = [value for value in ids if missing(value)]
        for batch in self.provider.fetch('browse', pending, region.region, region.currency, missing):
            if batch is None:
                yield None
                continue
            for app_id, value in batch.items():
                key = (app_id, region.region)
                record = self._evidence[key]
                if isinstance(value, SteamAccessError):
                    now = self.clock()
                    self._evidence[key] = replace(
                        record, listing=record.listing.failed(value.category, value.retryable, now),
                        offer=record.offer.failed(value.category, value.retryable, now),
                    )
                    previous = stale.get(app_id)
                    if not isinstance(value, SteamTemporaryError) and self.metadata.get(key, {}).get('source') == 'stale cache':
                        self.metadata.pop(key, None)
                    if isinstance(value, SteamTemporaryError) and previous and record.offer.can_fallback(now):
                        self.offers[key] = {**previous, 'source': 'stale cache'}
                    else:
                        self.offers[key] = {'status': value.category.value}
                    continue
                metadata = value['metadata']
                terms = value['offer_evidence']
                end = terms.claim_deadline
                # Denial supersedes listing flags but cannot renew or erase earlier credits.
                saved: GameMetadata = metadata if metadata is not None else {'unavailable': True}
                credits = self.metadata.get(key)
                if metadata is None and credits and credits.get('name'):
                    saved = {**credits, 'unavailable': True}
                    saved.pop('is_free', None)
                    saved.pop('source', None)
                listed_at = self.cache.put_observation('metadata', *key, saved, value['listing'], end)
                source = credits.get('source', 'cache') if metadata is None and credits else 'live'
                self.metadata[key] = {**saved, 'source': source}
                policy, boundary = listing_policy(value['listing'], app_id, listed_at)
                listing = Observation[ListingEvidence].observed(
                    value['listing'], listed_at, policy, claim_ends=end, event_at=boundary)
                live: PurchaseOffer = {**value['offer'], 'currency': region.currency}
                self.offers[key] = {**live, 'source': 'live'}
                if live['status'] == 'invalid_response':
                    selected = Observation(terms, 'live', listed_at).failed(SkipCategory.INVALID_RESPONSE, False, listed_at)
                else:
                    offered_at = self.cache.put_observation('offer', *key, live, terms, end)
                    selected = Observation[OfferEvidence].observed(
                        terms, offered_at, offer_lifetime(terms), claim_ends=end, event_at=terms.discount_ends)
                self._evidence[key] = record.with_browse(listing, selected)

    def prepare(self, ids: Sequence[str], regions: Sequence[RegionConfig]) -> None:
        for _ in self.prepare_steps(ids, regions):
            pass

    def prepare_steps(self, ids: Sequence[str], regions: Sequence[RegionConfig]) -> Iterator[None]:
        self.lookups = {}
        started = self.provider.attempts
        yield from self._prepare_raw(ids, regions)
        # A later country can supply a link stripped from a restricted record.
        for region in regions:
            yield from self._resolve(ids, region, regions)
        self.display_names.clear()
        if self.library_names is not None:
            yield from self._prepare_names(ids, regions, self.library_names)
        self.window_requests = self.provider.attempts - started

    def _prepare_names(self, ids: Sequence[str], regions: Sequence[RegionConfig],
                       names: LibraryNames) -> Iterator[None]:
        provider = self.provider
        now = self.clock()
        gaps = [key for key in ids if any(has_gap(self.effective_evidence(key, r.region), now)
                                          for r in regions)]
        pending = [key for key in gaps if not names.get(key, now)
                   and len(names_url([key])) <= provider.policy.url_bytes]
        for batch in plan_batches(pending, names_url, provider.policy.metadata_size, provider.policy.url_bytes):
            provider.check()
            if provider.should_yield(provider.attempts - provider.turn_start):
                yield None
                provider.check()
                provider.turn_start = provider.attempts
            batch = tuple(key for key in batch if not names.get(key, self.clock()))
            if not batch:
                continue
            http = provider.http
            try:
                with http.limit_attempts(1) if hasattr(http, "limit_attempts") else nullcontext():
                    provider.logical_calls += 1
                    payload = http.get_json(names_url(batch))
            except HttpClientError:
                provider.check()
                break
            provider.check()
            names.remember(batch, payload, self.clock())
        for key in gaps:
            if name := names.get(key, self.clock()):
                self.display_names[key] = name

    def _prepare_raw(self, ids: Sequence[str], regions: Sequence[RegionConfig]) -> Iterator[None]:
        for region in regions:
            self.provider.check()
            stale: dict[str, PriceCacheEntry | None] = {}

            def missing(app_id: str) -> bool:
                key = (app_id, region.region)
                if key in self.prefetched_lookups:
                    self.lookups[key] = self.prefetched_lookups[key]
                    return False
                cached = self.cache.get_price(app_id, region.region, region.currency)
                record = self._record(app_id, region)
                if cached is not None:
                    quote = Observation[QuoteEvidence].observed(
                        cached.result.quote, cached.fetched_at, cached.lifetime, cached_at=self.clock(),
                        claim_ends=cached.claim_ends, event_at=cached.sale_ends)
                    self._evidence[key] = replace(record, quote=quote, previous_quote=None)
                    if quote.origin == 'cache' and (not cached.result.price or cached.result.price.base_amount is not None):
                        self.lookups[key] = PriceLookup(cached.result, 'cache')
                        return False
                stale[app_id] = cached
                return True

            pending = [value for value in ids if missing(value)]
            for batch in self.provider.fetch('prices', pending, region.region, region.currency, missing):
                if batch is None:
                    yield None
                    continue
                for app_id, value in batch.items():
                    lookup: LookupResult
                    key = (app_id, region.region)
                    record = self._evidence[key]
                    quote: Observation[QuoteEvidence]
                    previous = stale[app_id]
                    previous_quote = None
                    if isinstance(value, SteamTemporaryError) and previous and record.quote.can_fallback(self.clock()):
                        lookup = PriceLookup(previous.result, 'stale cache')
                        quote = record.quote.failed(value.category, value.retryable, self.clock())
                    elif isinstance(value, SteamAccessError):
                        lookup = value
                        now = self.clock()
                        if previous and value.quote is not None:
                            # A rejected currency has its own amounts and timestamp.
                            previous_quote = record.quote
                        quote = (record.quote if previous and value.quote is None
                                 else Observation(value.quote, 'live', now if value.quote else None))
                        quote = quote.failed(value.category, value.retryable, now)
                    else:
                        fetched_at = self.cache.put_price(app_id, region.region, region.currency, value)
                        quote = Observation[QuoteEvidence].observed(value.quote, fetched_at, price_lifetime(value))
                        lookup = PriceLookup(value, 'live')
                    self.lookups[key] = lookup
                    self._evidence[key] = replace(record, quote=quote, previous_quote=previous_quote)
            yield from self.prepare_metadata(ids, region)
            for app_id in ids:
                self._apply_price_limits((app_id, region.region))

    def _resolve(self, ids: Sequence[str], region: RegionConfig,
                 regions: Sequence[RegionConfig]) -> Iterator[None]:
        country = region.region
        overrides: dict[str, str] = {}
        targets: dict[str, str] = {}
        reverse: list[str] = []
        selected = self.selected_ids.union(ids)

        def sources(app_id: str) -> list[ListingEvidence]:
            observations = [self._evidence[app_id, r.region] for r in regions
                            if (app_id, r.region) in self._evidence]
            return link_sources(self._evidence[app_id, country], observations, self.clock())

        for app_id in ids:
            key = (app_id, country)
            if key in self.prefetched_lookups:
                actual = self.effective_id(*key)
                self.lookups[actual, country] = self.prefetched_lookups[actual, country]
                continue
            self.identities.pop(key, None)
            original = self._evidence[key]
            if target := override_candidate(original, self.clock()):
                overrides[app_id] = target
            elif self.match_parents and needs_counterpart(original, self.clock()):
                candidates = sources(app_id)
                if not candidates:
                    continue
                parent_id = candidates[0].parent_app_id
                if parent_id is None:
                    reverse.append(app_id)
                elif str(parent_id) not in selected:
                    targets[app_id] = str(parent_id)

        if reverse:
            yield from self._find_children(reverse, country, sources, selected, targets)

        # No recursion. A destination needs only a listing. A counterpart
        # needs its own country quote and offer. The provider batches and rechecks misses.
        missing = [target for target in dict.fromkeys(targets.values()) if (target, country) not in self.lookups]
        if missing:
            yield from self._prepare_raw(missing, (region,))
        pages = [target for target in dict.fromkeys(overrides.values()) if (target, country) not in self.lookups]
        if pages:
            yield from self.prepare_metadata(pages, region, listing_only=True)
        now = self.clock()
        for app_id, target in overrides.items():
            if (override_candidate(self._evidence[app_id, country], now) == target
                    and confirms_destination(self._evidence[target, country], now)):
                self.identities[app_id, country] = RegionalIdentity("store_override", target)
        for app_id, target in targets.items():
            match = verify_counterpart(self._evidence[app_id, country], sources(app_id),
                                       self._evidence[target, country], now)
            if match:
                self.identities[app_id, country] = match

    def _find_children(self, parents: Sequence[str], country: str,
                       sources: Callable[[str], list[ListingEvidence]], selected: set[str],
                       targets: dict[str, str]) -> Iterator[None]:
        candidates: dict[str, set[str]] = {parent: set() for parent in parents}

        def consider(listings: ChildListings) -> None:
            for child, listing in listings.items():
                parent = str(listing.parent_app_id)
                if parent in candidates and matches_listing(
                        self._evidence[parent, country], sources(parent), child, listing):
                    candidates[parent].add(child)

        def loaded(batch: Sequence[str]) -> set[str]:
            if self.game_search:
                consider(self.game_search.child_listings(country))
            now = self.clock()
            consider(self.cache.child_listings(set(batch), country, now))
            known = set()
            for parent in batch:
                cached = self.child_queries.get(country, parent, now)
                if cached is not None:
                    consider(cached)
                if cached is not None or candidates[parent]:
                    known.add(parent)
            return known

        known = loaded(parents)
        missing = [key for key in parents if key not in known]
        for result in self.provider.discover_children(missing, country, loaded):
            if result is None:
                yield None
            else:
                batch, children = result
                self.child_queries.remember(country, batch, children, self.clock())
                consider(children)
        for parent, matches in candidates.items():
            if len(matches) == 1:
                child = next(iter(matches))
                if child not in selected:
                    targets[parent] = child

    def _apply_price_limits(self, key: CacheKey) -> None:
        """Combine the two sources without renewing the quote or fetching again."""
        lookup = self.lookups[key]
        record = self._evidence[key]
        quote = record.quote
        if isinstance(lookup, SteamAccessError) or quote.observed_at is None:
            return
        now = self.clock()
        listing = record.listing.value if record.listing.can_fallback(now) else None
        terms = record.offer.value if record.offer.can_fallback(now) else None
        conflict = price_conflicts(lookup.result, listing, terms)
        # A boundary crossed during this request still applies to the matching
        # quote. An old cached offer cannot cap a new post-sale observation.
        end = matching_sale_end(lookup.result, record.offer.value if record.offer.origin == 'live' else terms)
        if end is None and not conflict and quote.claim_ends is None:
            return
        lifetime = price_lifetime(lookup.result, conflict=conflict, claim=quote.claim_ends is not None)
        limited = quote.shortened(lifetime, event_at=end)
        new_conflict = conflict and (quote.origin == 'live' or quote.valid_until != limited.valid_until)
        if limited.event_at != quote.event_at or new_conflict:
            self.cache.limit_price(*key, quote.observed_at, limited.event_at, conflict)
        self._evidence[key] = replace(record, quote=limited,
            listing=record.listing.shortened(CONFLICT) if conflict else record.listing)

    def get_regional_price(self, app_id: str, region: str, expected_currency: str) -> PriceLookup:
        app_id = self.effective_id(app_id, region)
        value = self.lookups[(app_id, region)]
        if isinstance(value, SteamAccessError):
            raise value
        evidence = self.storefront_evidence(app_id, region)
        now = self.clock()
        if evidence.quote.expired(now):
            raise SteamAccessError(SkipCategory.RECHECK_REQUIRED.label, app_id=app_id, region=region,
                                   category=SkipCategory.RECHECK_REQUIRED, retryable=True)
        if value.source == 'stale cache' and not evidence.quote.can_fallback(now):
            raise SteamTemporaryError('Cached price exceeded the fallback age', app_id=app_id, region=region)
        meta = self.metadata.get((app_id, region))
        # The legacy catalog flag describes a free product. A priced listing can
        # independently report free access, including a trial or a timed claim.
        if meta and meta.get('name'):
            value = replace(value, result=replace(value.result, game_name=meta['name'],
                is_free=(None if 'is_free' not in meta and not value.result.price
                         else not value.result.price and free_listing(evidence, now)),
                developers=tuple(meta['developers']), publishers=tuple(meta['publishers'])))
        claim = claim_price(evidence, now)
        if claim is not None:
            result = replace(value.result, status=PriceStatus.AVAILABLE, price=claim, is_free=False, detail=None)
            return PriceLookup(result, evidence.offer.origin or value.source, evidence)
        if value.result.price and value.result.price.base_amount is not None:
            value = replace(value, result=replace(value.result, price=normalize_discount(value.result.price)))
        return replace(value, evidence=evidence)

    def best_offers(self, app_id: str, regions: Sequence[RegionConfig]) -> dict[str, PurchaseOffer]:
        output = {}
        selected = app_id
        for region in regions:
            app_id = self.effective_id(selected, region.region)
            value: PurchaseOffer = self.offers.get((app_id, region.region), {'status': 'unavailable'}).copy()
            evidence = self.storefront_evidence(app_id, region.region)
            now = self.clock()
            if evidence.offer.expired(now):
                value = {'status': 'expired'}
            elif (value.get('price') and evidence.offer.value and evidence.offer.value.is_free_to_keep
                  and claim_price(evidence, now) is None):
                value = {'status': 'unconfirmed_claim'}
            elif value.get('source') == 'stale cache' and not evidence.offer.can_fallback(now):
                value = {'status': 'temporary_failure'}
            default = self.lookups.get((app_id, region.region))
            if isinstance(default, SteamAccessError) and default.category is SkipCategory.REGION_MISMATCH:
                value = {'status': 'region_mismatch'}
            if value.get('price'):
                price = value['price'].copy()
                if 'discount_calculated' not in price:
                    percent = price.get('discount_percent')
                    price['discount_calculated'] = percent is not None and not float(percent).is_integer()
                price['source'] = value.get('source')
                value['price'] = normalize_discount(StorePrice(**price)).to_fields()
            output[region.region] = value
        return output
