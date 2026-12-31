"""Interpret public storefront evidence without assuming ownership or package membership."""

from typing import Literal, TypedDict

from .models import PriceFields, PurchaseOffer, StorePrice
from .storefront_evidence import ListingEvidence, Observation, StorefrontEvidence


type Availability = Literal["available", "restricted", "unavailable", "unknown"]
type Promotion = Literal["sale", "free_to_keep", "none_reported", "unknown"]
type PlayAccess = Literal["temporary_play", "none_reported", "unknown"]
type Condition = Literal["known_prerequisite", "unresolved", "none_reported"]


class RouteStatus(TypedDict):
    availability: Availability
    reason: str
    pricing: Literal["priced", "free_listing", "missing"]
    promotion: Promotion
    condition: Condition
    prerequisite_app_ids: list[int]


class StorefrontStatus(TypedDict):
    game: RouteStatus
    offer: RouteStatus
    play_access: PlayAccess
    unlisted: bool | None
    coming_soon: bool | None


def _fresh[T](observation: Observation[T], now: float) -> bool:
    return (observation.observed_at is not None and observation.valid_until is not None
            and observation.observed_at <= now < observation.valid_until)


def claim_price(facts: StorefrontEvidence, now: float) -> StorePrice | None:
    """Resolve the current package separately from the paid quote preserved in SQLite."""
    listing, terms, quote = facts.listing.value, facts.offer.value, facts.quote.value
    if (not terms or not terms.zero_claim
            or not terms.id or terms.free_with_master_sub_appid or terms.must_purchase_as_set
            or not listing or listing.result_code != 1 or listing.country_restricted
            or listing.visible is False or listing.free_weekend
            or not quote or not quote.success or quote.currency not in (None, facts.expected_currency)):
        return None
    if (facts.offer.failure or facts.listing.failure or facts.quote.failure
            or not _fresh(facts.listing, now) or not _fresh(facts.offer, now) or not _fresh(facts.quote, now)):
        return None

    # A claim can be confirmed even when the regular price is uncertain.
    base = None
    if terms.reference == "regular" and terms.original_price_in_cents is not None:
        cents = int(terms.original_price_in_cents)
        if cents > 0 and quote.initial in (None, cents):
            base = cents / 100
    calculated = bool(base and (not terms.discount or terms.discount.reported != 100))
    return StorePrice(facts.country, facts.expected_currency, 0, base, 100 if base else None,
                      discount_calculated=calculated)


def free_listing(facts: StorefrontEvidence, now: float) -> bool:
    """An explicit listing flag is required. Temporary or conditional access cannot establish this."""
    listing = facts.listing.value
    offer = facts.offer.value
    if offer and (offer.is_free_to_keep or (
            offer.final_price_in_cents is not None and int(offer.final_price_in_cents) == 0
            and offer.original_price_in_cents is not None and int(offer.original_price_in_cents) > 0)):
        return False
    return bool(listing and _fresh(facts.listing, now) and listing.result_code == 1
                and listing.is_free and not listing.is_free_temporarily and not listing.free_weekend
                and not listing.country_restricted and not facts.quote.expired(now))


def _play_access(listing: ListingEvidence | None, app_id: str, now: float) -> PlayAccess:
    if not listing or listing.result_code != 1 or listing.country_restricted:
        return "unknown"
    trial = listing.free_weekend
    if not trial:
        return "unknown" if listing.is_free_temporarily else "none_reported"
    if (trial.app_id not in (None, int(app_id)) or not trial.start_time or not trial.end_time
            or trial.start_time >= trial.end_time):
        return "unknown"
    return "temporary_play" if trial.start_time <= now < trial.end_time else "none_reported"


def _sale(price: PriceFields) -> Promotion:
    base = price.get("base_amount")
    if base is not None and base > price["amount"]:
        return "sale"
    return "none_reported"


def _route[T](price: PriceFields | None, observation: Observation[T], now: float,
              missing_reason: str, prerequisites: list[int], unresolved: bool) -> RouteStatus:
    state: RouteStatus = {
        "availability": "unknown", "reason": missing_reason,
        "pricing": "priced" if price else "missing", "promotion": "unknown",
        "condition": "unresolved" if unresolved else "known_prerequisite" if prerequisites else "none_reported",
        "prerequisite_app_ids": prerequisites,
    }
    if observation.expired(now):
        state["pricing"] = "missing"
        state["reason"] = "expired"
    elif observation.failure:
        state["reason"] = observation.failure
    elif observation.observed_at is not None and not _fresh(observation, now):
        state["reason"] = "stale"
    elif price:
        state.update({"availability": "available", "reason": "quoted", "promotion": _sale(price)})
    return state


def classify(facts: StorefrontEvidence, price: PriceFields | None,
             selected: PurchaseOffer, now: float) -> StorefrontStatus:
    """Prices come from validated regional lookups. Raw numbers can include rejected currencies."""
    listing = facts.listing.value if _fresh(facts.listing, now) else None
    terms = facts.offer.value if _fresh(facts.offer, now) else None
    # A generic parent link can also describe a demo. Keep it as a relationship
    # unless the listing identifies a DLC parent.
    related = listing.dlc_parent_app_ids if listing else None
    parents = [parent for parent in dict.fromkeys(related or ()) if parent and parent != int(facts.app_id)]
    relationship_only = bool(listing and listing.parent_app_id and listing.parent_app_id not in parents)
    restricted = bool(listing and listing.country_restricted)
    denied = bool(listing and listing.result_code == 15)
    quote = facts.quote.value
    missing = "lookup_unsuccessful" if quote and not quote.success else "no_quote"
    game = _route(price, facts.quote, now, missing, parents, not listing or denied or relationship_only)
    extras = list(parents)
    if terms and terms.free_with_master_sub_appid and terms.free_with_master_sub_appid not in extras:
        extras.append(terms.free_with_master_sub_appid)
    unresolved = (not terms or terms.status != "available" or terms.kind == "bundle"
                  or bool(terms.must_purchase_as_set) or relationship_only and not extras)
    offer = _route(selected.get("price"), facts.offer, now,
                   terms.status if terms and terms.status != "available" else "no_offer", extras, unresolved)
    if selected["status"] == "region_mismatch":
        offer.update({"availability": "unknown", "reason": "region_mismatch", "promotion": "unknown"})
    if listing and (restricted or denied):
        if price or listing.is_free:
            game.update({"availability": "unknown", "reason": "conflicting_listing", "promotion": "unknown"})
        elif restricted:
            game.update({"availability": "restricted", "reason": "country_restriction"})
        else:
            game.update({"availability": "unknown", "reason": "access_denied"})
        if offer["pricing"] == "priced":
            offer.update({"availability": "unknown", "reason": "conflicting_listing", "promotion": "unknown"})
    elif free_listing(facts, now):
        if price and price["amount"] > 0:
            game.update({"availability": "unknown", "reason": "conflicting_listing", "promotion": "unknown"})
        elif price is None:
            game.update({"availability": "available", "reason": "explicit_free", "pricing": "free_listing",
                        "promotion": "none_reported"})
    elif game["reason"] == "no_quote":
        if facts.listing.failure:
            game["reason"] = facts.listing.failure
        elif listing and listing.is_free_temporarily:
            game["reason"] = "temporary_access"

    if terms and terms.is_free_to_keep and claim_price(facts, now) is not None:
        game.update({"availability": "available", "reason": "claim_package", "pricing": "priced",
                     "promotion": "free_to_keep"})
        offer["promotion"] = "free_to_keep"
    elif terms and terms.is_free_to_keep and not facts.offer.failure:
        offer.update({"availability": "unknown", "reason": "unconfirmed_claim", "promotion": "unknown"})
    elif (price and quote and quote.discount and quote.discount.reason == "inconsistent_percentage"
          and game["promotion"] != "sale"):
        game["promotion"] = "unknown"
    return {
        "game": game, "offer": offer, "play_access": _play_access(listing, facts.app_id, now),
        "unlisted": listing.unlisted if listing else None,
        "coming_soon": listing.is_coming_soon if listing else None,
    }
