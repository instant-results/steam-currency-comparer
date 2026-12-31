"""Selected fields from anonymous regional lookups, independent of display policy."""

import re
from collections.abc import Mapping
from dataclasses import dataclass, replace
from decimal import Decimal, ROUND_FLOOR
from typing import Literal

from .cache_policy import Lifetime
from .models import DiscountEvidence, QuoteEvidence, SkipCategory


@dataclass(frozen=True, slots=True)
class FreeWeekend:
    start_time: int | None
    end_time: int | None
    app_id: int | None


@dataclass(frozen=True, slots=True)
class CreatorCredit:
    name: str
    creator_id: int | None


@dataclass(frozen=True, slots=True)
class ListingEvidence:
    result_code: int
    name: str | None
    visible: bool | None
    country_restricted: bool | None
    is_free: bool | None
    is_free_temporarily: bool | None
    free_weekend: FreeWeekend | None
    is_coming_soon: bool | None
    unlisted: bool | None
    parent_app_id: int | None
    dlc_parent_app_ids: tuple[int, ...] | None
    app_type: int | None = None
    developer_credits: tuple[CreatorCredit, ...] | None = None
    publisher_credits: tuple[CreatorCredit, ...] | None = None
    store_override_id: int | None = None
    invalid_override: bool = False


@dataclass(frozen=True, slots=True)
class OfferEvidence:
    status: Literal["missing", "access_denied", "invalid_response", "subscription_unsupported", "available"]
    kind: Literal["package", "bundle"] | None = None
    id: int | None = None
    name: str | None = None
    original_price_in_cents: str | int | None = None
    final_price_in_cents: str | int | None = None
    discount: DiscountEvidence | None = None
    reference: Literal["regular", "bundle", "compliance"] | None = None
    currency_basis: Literal["requested_storefront"] = "requested_storefront"
    must_purchase_as_set: bool | None = None
    recurring: bool | None = None
    is_free_to_keep: bool | None = None
    free_to_keep_ends: int | None = None
    free_to_keep_base_package: int | None = None
    free_with_master_sub_appid: int | None = None
    discount_ends: int | None = None

    @property
    def zero_claim(self) -> bool:
        return (self.status == "available" and self.kind == "package" and self.is_free_to_keep is True
                and self.final_price_in_cents is not None and int(self.final_price_in_cents) == 0)

    @property
    def claim_deadline(self) -> int | None:
        return self.free_to_keep_ends if self.zero_claim else None


@dataclass(frozen=True, slots=True)
class Observation[T]:
    """A failed refresh can accompany an older observation without dating it anew."""

    value: T | None = None
    origin: Literal["live", "cache", "stale cache"] | None = None
    observed_at: float | None = None
    valid_until: float | None = None
    failure: SkipCategory | Literal["access_denied"] | None = None
    retryable: bool | None = None
    failed_at: float | None = None
    claim_ends: int | None = None
    event_at: int | None = None
    stale_until: float | None = None

    def expired(self, now: float) -> bool:
        return ((self.claim_ends is not None and now >= self.claim_ends)
                or (self.event_at is not None and now >= self.event_at))

    def can_fallback(self, now: float) -> bool:
        return (self.observed_at is not None and self.stale_until is not None
                and self.observed_at <= now < self.stale_until and not self.expired(now))

    def capped(self, end: int | None) -> Observation[T]:
        if end is None or self.claim_ends is not None and self.claim_ends <= end:
            return self
        return replace(self, claim_ends=end, valid_until=min(self.valid_until, end)
                       if self.valid_until is not None else None,
                       stale_until=min(self.stale_until, end) if self.stale_until is not None else None)

    @classmethod
    def observed(cls, value: T | None, fetched_at: float, policy: Lifetime, *,
                 cached_at: float | None = None, claim_ends: int | None = None,
                 event_at: int | None = None) -> Observation[T]:
        valid_until = fetched_at + policy.fresh
        stale_until = fetched_at + policy.max_age
        for limit in (event_at, claim_ends):
            if limit is not None:
                valid_until = min(valid_until, limit)
                stale_until = min(stale_until, limit)
        origin: Literal["live", "cache", "stale cache"] = "live"
        if cached_at is not None:
            origin = "cache" if fetched_at <= cached_at < valid_until else "stale cache"
        return cls(value, origin, fetched_at, valid_until, claim_ends=claim_ends,
                   event_at=event_at, stale_until=stale_until)

    def shortened(self, policy: Lifetime, *, cached_at: float | None = None,
                  event_at: int | None = None) -> Observation[T]:
        if self.observed_at is None or self.valid_until is None or self.stale_until is None:
            return self
        until = min(self.valid_until, self.observed_at + policy.fresh)
        stale = min(self.stale_until, self.observed_at + policy.max_age)
        if self.event_at is not None and (event_at is None or self.event_at < event_at):
            event_at = self.event_at
        if event_at is not None:
            until, stale = min(until, event_at), min(stale, event_at)
        return replace(self, valid_until=until, stale_until=stale, event_at=event_at,
                       origin="stale cache" if cached_at is not None and cached_at >= until else self.origin)

    def failed(self, category: SkipCategory | Literal["access_denied"], retryable: bool, now: float) -> Observation[T]:
        return replace(self, origin=self.origin or "live", failure=category, retryable=retryable, failed_at=now)


@dataclass(frozen=True, slots=True)
class StorefrontEvidence:
    app_id: str
    country: str
    expected_currency: str
    pricing_region: str | None = None
    quote: Observation[QuoteEvidence] = Observation()
    listing: Observation[ListingEvidence] = Observation()
    offer: Observation[OfferEvidence] = Observation()
    previous_quote: Observation[QuoteEvidence] | None = None

    def with_browse(self, listing: Observation[ListingEvidence],
                    offer: Observation[OfferEvidence]) -> StorefrontEvidence:
        if listing.value and listing.value.result_code == 15:
            assert listing.observed_at is not None
            listing = listing.failed("access_denied", False, listing.observed_at)
        if offer.value and offer.value.status == "access_denied":
            assert offer.observed_at is not None
            offer = offer.failed("access_denied", False, offer.observed_at)
        quote = self.quote
        if (offer.claim_ends is not None and quote.observed_at is not None
                and quote.observed_at < offer.claim_ends):
            quote = quote.capped(offer.claim_ends)
        return replace(self, quote=quote, listing=listing, offer=offer)

    @property
    def claim_deadline(self) -> int | None:
        """A new paid quote checked after expiry can stand on its own."""
        if self.quote.claim_ends is not None:
            return self.quote.claim_ends
        if self.previous_quote is not None and self.quote.failure is not None:
            return self.previous_quote.claim_ends or self.offer.claim_ends
        end = self.offer.claim_ends
        if (end is not None and self.quote.observed_at is not None and self.quote.observed_at >= end
                and self.quote.failure is None and self.quote.value and self.quote.value.final is not None):
            return None
        return end


def _flag(value: object) -> bool | None:
    return value if isinstance(value, bool) else None


def _uint(value: object) -> int | None:
    return value if type(value) is int and 0 <= value < 2**32 else None


def _store_target(value: object) -> int | None:
    # Parse a destination as data only. Never request a URL from a response.
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"(?:(?:https?://store\.steampowered\.com)?/)?app/([1-9][0-9]{0,9})(?:/[\w-]*)?/?", value)
    return _uint(int(match[1])) if match else None


def _credits(basic: object, role: str) -> tuple[CreatorCredit, ...] | None:
    entries = basic.get(role) if isinstance(basic, dict) else None
    if not isinstance(entries, list):
        return None
    credits = []
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str) or not entry["name"].strip():
            return None
        ident = _uint(entry.get("creator_clan_account_id"))
        if "creator_clan_account_id" in entry and ident is None:
            return None
        credits.append(CreatorCredit(entry["name"].strip(), ident or None))
    return tuple(dict.fromkeys(credits))


def listing_evidence(item: Mapping[str, object], code: int) -> ListingEvidence:
    name = item.get("name")
    weekend = item.get("free_weekend")
    related = item.get("related_items")
    if not isinstance(related, dict):
        related = {}
    parents = related.get("dlc_parent_appids")
    override = item.get("store_url_path_override")
    target = _store_target(override)
    return ListingEvidence(
        app_type=_uint(item.get("type")),
        developer_credits=_credits(item.get("basic_info"), "developers"),
        publisher_credits=_credits(item.get("basic_info"), "publishers"),
        store_override_id=target,
        invalid_override=override not in (None, "") and target is None,
        result_code=code,
        name=name if isinstance(name, str) else None,
        visible=_flag(item.get("visible")),
        # This spelling is part of the StoreBrowse protocol.
        country_restricted=_flag(item.get("unvailable_for_country_restriction")),
        is_free=_flag(item.get("is_free")),
        is_free_temporarily=_flag(item.get("is_free_temporarily")),
        free_weekend=FreeWeekend(_uint(weekend.get("start_time")), _uint(weekend.get("end_time")),
                                 _uint(weekend.get("appid"))) if isinstance(weekend, dict) else None,
        is_coming_soon=_flag(item.get("is_coming_soon")),
        unlisted=_flag(item.get("unlisted")),
        parent_app_id=_uint(related.get("parent_appid")),
        dlc_parent_app_ids=(tuple(parents) if isinstance(parents, list)
                            and all(_uint(parent) for parent in parents) else None),
    )


def _consistent(base: float, current: float, reported: float) -> bool:
    """Accept integer rounding/truncation and one minor unit of price rounding."""
    if base == current:
        return reported == 0
    if base > 0 and current == 0:
        return reported == 100
    if not (base > current > 0 and 0 < reported < 100):
        return False
    integer = float(reported).is_integer()
    lower = max(0, reported - (0.5 if integer else 0.005))
    upper = min(100, reported + (1 if integer else 0.005))
    return base * (1 - upper / 100) - 0.01 < current <= base * (1 - lower / 100) + 0.01


def _calculated(base: float, current: float) -> int:
    # Decimal avoids turning an exact 70% into 69% through binary rounding.
    percent = (Decimal(str(base)) - Decimal(str(current))) * 100 / Decimal(str(base)) if base else Decimal(0)
    return int(percent.to_integral_value(rounding=ROUND_FLOOR))


def discount_details(base: float | None, current: float, reported: object) -> tuple[float | None, bool]:
    """Prefer Steam's percentage when consistent with the known regular price."""
    if base is None:
        return None, False
    if ((type(reported) is int or type(reported) is float) and 0 <= reported <= 100
            and _consistent(base, current, reported)):
        return reported, False
    return _calculated(base, current), True


def discount_evidence(initial: float | None, final: float, reported: object) -> DiscountEvidence:
    """Keep the supplied percentage even when price arithmetic disagrees."""
    percent = reported if type(reported) is int and 0 <= reported <= 100 else None
    if not initial:
        return DiscountEvidence(percent, None, "missing_reference")
    calculated = _calculated(initial, final)
    if percent is None:
        return DiscountEvidence(None, calculated, "missing_percentage")
    matches = _consistent(initial / 100, final / 100, percent)
    return DiscountEvidence(percent, calculated, None if matches else "inconsistent_percentage")


def _discount_end(option: Mapping[str, object], original: str | int | None,
                  final: str | int | None) -> int | None:
    """The first ending component invalidates a combined advertised discount."""
    entries = option.get("active_discounts")
    if (not isinstance(entries, list) or not entries or option.get("is_free_to_keep")
            or option.get("recurrence_info") or final is None or original is None
            or int(final) >= int(original)):
        return None
    ends: list[int] = []
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("master_sub_appid"):
            return None
        end = _uint(entry.get("discount_end_date"))
        if not end:
            return None
        ends.append(end)
    return min(ends)


def offer_evidence(
    option: Mapping[str, object], kind: Literal["bundle", "package"], offer_id: int, name: str,
    original: str | int | None, final: str | int | None,
) -> OfferEvidence:
    recurring = option.get("recurrence_info")
    suppressed = option.get("hide_discount_pct_for_compliance") or option.get("price_cannot_be_displayed_as_discount")
    reference: Literal["regular", "bundle", "compliance"] | None = None
    if original is not None:
        reference = "compliance" if suppressed else "bundle" if kind == "bundle" else "regular"
    base = int(original) if original is not None and reference == "regular" else None
    return OfferEvidence(
        status="subscription_unsupported" if recurring else "available",
        kind=kind, id=offer_id, name=name,
        original_price_in_cents=original, final_price_in_cents=final,
        reference=reference,
        discount=discount_evidence(base, int(final), option.get("discount_pct")) if final is not None else None,
        must_purchase_as_set=_flag(option.get("must_purchase_as_set")),
        recurring=bool(recurring) if isinstance(recurring, dict) else None,
        is_free_to_keep=_flag(option.get("is_free_to_keep")),
        free_to_keep_ends=_uint(option.get("free_to_keep_ends")),
        free_to_keep_base_package=_uint(option.get("free_to_keep_base_package")),
        free_with_master_sub_appid=_uint(option.get("free_with_master_sub_appid")),
        discount_ends=_discount_end(option, original, final),
    )
