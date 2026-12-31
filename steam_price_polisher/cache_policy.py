"""Steam observation lifetimes, in seconds from retrieval. No background refresh."""

from dataclasses import dataclass
from typing import TYPE_CHECKING

from .models import PriceStatus, RegionalPriceResult

if TYPE_CHECKING:
    from .storefront_evidence import ListingEvidence, OfferEvidence


MINUTE = 60
HOUR = 60 * MINUTE
DAY = 24 * HOUR
SEARCH_TTL = 10 * MINUTE


@dataclass(frozen=True, slots=True)
class Lifetime:
    fresh: float
    max_age: float

    def reusable(self, fetched_at: float, now: float, *, fallback: bool = False) -> bool:
        return 0 <= now - fetched_at < (self.max_age if fallback else self.fresh)


REGULAR = Lifetime(HOUR, DAY)
SALE = Lifetime(15 * MINUTE, HOUR)
OFFER = Lifetime(15 * MINUTE, HOUR)
AMBIGUOUS = Lifetime(30 * MINUTE, HOUR)
CONFLICT = Lifetime(5 * MINUTE, HOUR)
LISTING = Lifetime(HOUR, DAY)
RESTRICTION = Lifetime(6 * HOUR, DAY)
FREE_LISTING = Lifetime(6 * HOUR, DAY)
WEEKEND = Lifetime(2 * HOUR, 2 * HOUR)
CREDITS = Lifetime(7 * DAY, 30 * DAY)
CATALOG = Lifetime(6 * HOUR, DAY)


def price_lifetime(result: RegionalPriceResult, *, conflict: bool = False,
                   claim: bool = False) -> Lifetime:
    discount = result.quote.discount if result.quote else None
    if conflict or discount and discount.reason == "inconsistent_percentage":
        return CONFLICT
    if claim:
        return SALE
    if result.status != PriceStatus.AVAILABLE:
        return AMBIGUOUS
    price = result.price
    if price and ((price.discount_percent or 0) > 0
                  or price.base_amount is not None and price.amount < price.base_amount):
        return SALE
    return REGULAR


def listing_policy(listing: ListingEvidence | None, app_id: str,
                   observed_at: float) -> tuple[Lifetime, int | None]:
    """A trial limits access evidence only. A paid purchase has its own clock."""
    if not listing:
        return LISTING, None
    if listing.country_restricted:
        return RESTRICTION, None
    if listing.result_code == 15:
        return AMBIGUOUS, None
    trial = listing.free_weekend
    if trial and trial.app_id in (None, int(app_id)):
        start, end = trial.start_time, trial.end_time
        if start and end and start >= end:
            return LISTING, None
        if start and observed_at < start:
            return WEEKEND, start
        if not end or observed_at < end:
            return WEEKEND, end or None
    if listing.is_free_temporarily and not trial:
        return AMBIGUOUS, None
    if listing.is_free and not trial:
        return FREE_LISTING, None
    return LISTING, None


def offer_lifetime(offer: OfferEvidence | None) -> Lifetime:
    if offer and offer.discount and offer.discount.reason == "inconsistent_percentage":
        return CONFLICT
    return OFFER


def price_conflicts(result: RegionalPriceResult, listing: ListingEvidence | None,
                    offer: OfferEvidence | None) -> bool:
    """A cheaper package alone is not evidence against the default quote."""
    if not result.price or not listing:
        return False
    if listing.country_restricted or listing.result_code == 15:
        return True
    if listing.free_weekend or listing.is_free_temporarily or offer and offer.is_free_to_keep:
        return False
    return listing.is_free is True and result.price.amount > 0


def matching_sale_end(result: RegionalPriceResult, offer: OfferEvidence | None) -> int | None:
    """Only a matching discounted package can constrain the separate app quote."""
    quote = result.quote
    if (not quote or not offer or offer.kind != "package" or offer.reference != "regular"
            or offer.discount_ends is None or offer.original_price_in_cents is None
            or offer.final_price_in_cents is None):
        return None
    if (quote.initial == int(offer.original_price_in_cents)
            and quote.final == int(offer.final_price_in_cents)):
        return offer.discount_ends
    return None
