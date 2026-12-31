"""Direct regional relationships. No title searches, link chains or price inference."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from .availability import claim_price, free_listing
from .storefront_evidence import CreatorCredit, ListingEvidence, Observation, StorefrontEvidence


@dataclass(frozen=True, slots=True)
class RegionalIdentity:
    reason: Literal["store_override", "direct_parent", "unpriced_parent", "reverse_child", "unpriced_child"]
    target_app_id: str
    # Keep the original denial separately when the effective observation changes.
    original: StorefrontEvidence | None = None

    @property
    def substitutes(self) -> bool:
        return self.reason in ("direct_parent", "reverse_child")


def fresh[T](observation: Observation[T], now: float) -> bool:
    return (observation.failure in (None, "access_denied")
            and observation.observed_at is not None and observation.valid_until is not None
            and observation.observed_at <= now < observation.valid_until)


def triggers(facts: StorefrontEvidence, now: float) -> tuple[bool, int | None]:
    listing = facts.listing.value
    if not listing or not fresh(facts.listing, now):
        return False, None
    return listing.country_restricted is True, listing.store_override_id


def override_candidate(facts: StorefrontEvidence, now: float) -> str | None:
    _, target = triggers(facts, now)
    listing = facts.listing.value
    if (not target or not listing or target == int(facts.app_id)
            or listing.parent_app_id not in (None, target) or listing.dlc_parent_app_ids):
        return None
    return str(target)


def confirms_destination(target: StorefrontEvidence, now: float) -> bool:
    listing = target.listing.value
    return bool(fresh(target.listing, now) and listing and listing.result_code == 1
                and listing.visible is True and not listing.country_restricted
                and not listing.store_override_id and not listing.invalid_override
                and not listing.parent_app_id and not listing.dlc_parent_app_ids)


def developers_agree(*groups: tuple[CreatorCredit, ...] | None) -> bool:
    # Resolve exact names to a unique known ID across all observations. A
    # missing ID in one country cannot hide conflicting IDs in two others.
    names: dict[str, int] = {}
    for group in groups:
        if not group:
            return False
        for credit in group:
            if credit.creator_id and names.setdefault(credit.name, credit.creator_id) != credit.creator_id:
                return False
    sets = [{names.get(x.name, x.name) for x in group} for group in groups if group]
    sets.sort(key=len)
    return len(sets) >= 2 and all(left <= right for left, right in zip(sets, sets[1:]))


def _game(listing: ListingEvidence) -> bool:
    return bool(listing.result_code == 1 and listing.visible is True and listing.app_type == 0
                and listing.name and listing.name.strip() and listing.developer_credits
                and not listing.country_restricted and not listing.dlc_parent_app_ids
                and not listing.store_override_id and not listing.invalid_override)


def needs_counterpart(facts: StorefrontEvidence, now: float) -> bool:
    restricted, override = triggers(facts, now)
    listing, quote, offer = facts.listing.value, facts.quote.value, facts.offer.value
    return bool(restricted and not override and listing and not listing.invalid_override
                and listing.app_type in (None, 0) and not listing.dlc_parent_app_ids
                and not listing.is_free and not listing.is_free_temporarily and not listing.free_weekend
                and fresh(facts.quote, now) and quote and quote.final is None
                and fresh(facts.offer, now) and offer and offer.status in ("missing", "access_denied"))


def link_sources(facts: StorefrontEvidence, observations: Sequence[StorefrontEvidence],
                 now: float) -> list[ListingEvidence]:
    """Only identity may cross countries. Require consistent fresh source records."""
    local = facts.listing.value
    if not local or not needs_counterpart(facts, now):
        return []
    sources = [entry.listing.value for entry in observations
               if entry.app_id == facts.app_id and fresh(entry.listing, now)
               and entry.listing.value and entry.listing.value.result_code == 1
               and not entry.listing.value.country_restricted]
    if not sources:
        return []
    parent = sources[0].parent_app_id
    # Only consistent, parentless sources allow a reverse lookup.
    if (parent == 0 or parent == int(facts.app_id) or local.parent_app_id not in (None, parent)
            or local.name and local.name != sources[0].name):
        return []
    if any(not _game(source) or source.parent_app_id != parent or source.name != sources[0].name
           for source in sources):
        return []
    return sources


def matches_listing(original: StorefrontEvidence, sources: Sequence[ListingEvidence],
                    target_id: str, local: ListingEvidence) -> bool:
    """Apply one commercial identity rule, regardless of which end was selected."""
    if not sources or not _game(local) or target_id == original.app_id:
        return False
    if sources[0].parent_app_id is None:
        if local.parent_app_id != int(original.app_id):
            return False
    elif local.parent_app_id or sources[0].parent_app_id != int(target_id):
        return False
    if sources[0].name != local.name:
        return False
    groups = [source.developer_credits for source in sources]
    selected = original.listing.value
    if selected and selected.developer_credits:
        groups.append(selected.developer_credits)
    return developers_agree(local.developer_credits, *groups)


def verify_counterpart(original: StorefrontEvidence, sources: Sequence[ListingEvidence],
                       target: StorefrontEvidence, now: float) -> RegionalIdentity | None:
    local = target.listing.value
    if (original.country != target.country or not fresh(target.listing, now) or not local
            or not matches_listing(original, sources, target.app_id, local)):
        return None
    child = sources[0].parent_app_id is None
    quote = target.quote.value
    if (not fresh(target.quote, now) or not quote
            or free_listing(target, now) or not fresh(target.offer, now)
            or target.offer.value and target.offer.value.free_with_master_sub_appid):
        return None
    if claim_price(target, now) or (quote.success and quote.currency == target.expected_currency
                                   and quote.final is not None):
        return RegionalIdentity("reverse_child" if child else "direct_parent", target.app_id, original)
    return RegionalIdentity("unpriced_child" if child else "unpriced_parent", target.app_id)
