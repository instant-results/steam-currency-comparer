"""Build public comparison fields without accessing job state, HTTP or storage."""

from collections.abc import Iterable, Mapping
from dataclasses import asdict
from datetime import datetime, timezone
from typing import Literal, NotRequired, TypedDict, cast

from .analysis import AnalysisProgress, STEAM_WISHLIST_ORDERS
from .availability import StorefrontStatus
from .discovery import DiscoveryFailure, DiscoveryRequest
from .http_client import NETWORK_ACCESS_MESSAGE, is_network_access_denied
from .models import DefaultPrice, ExchangeRate, PriceFields, PurchaseOffer, SkipCategory

ORDER_MESSAGES = {
    "priority": "Comparing games in personal priority order…",
    "date_added": "Comparing newest wishlist additions first…",
    "name": "Loading game names to prepare alphabetical order…",
    "price": "Preparing baseline prices to load the cheapest primary offers first…",
    "discount": "Preparing baseline offers to load the largest discounts first…",
    "top_selling": "Comparing games in Steam's Top Selling order…",
    "release_date": "Comparing games in Steam's Release Date order…",
    "review_score": "Comparing games in Steam's Review Score order…",
}

OFFER_FAILURES = {"temporary_failure", "request_failure", "invalid_response", "region_mismatch"}


class FailureFields(TypedDict):
    state: Literal["failed"]
    error: str
    error_code: NotRequired[str]
    message: NotRequired[str]


class CompletionFields(TypedDict):
    state: Literal["complete", "partial"]
    message: str


class RateRow(TypedDict):
    currency: str
    rate_to_pln: float
    effective_date: str | None
    source: str
    cache_status: str
    checked_at_utc: str
    retrieved_at_utc: str | None


class ComparisonFields(TypedDict):
    app_id: str
    name: str
    home_price: PriceFields
    alternatives: tuple[dict[str, object], ...]
    is_fair: bool


class SkippedFields(TypedDict):
    app_id: str
    name: str
    reason: str
    category: str
    region: str | None
    retryable: bool


class ComparisonRow(TypedDict):
    index: int
    total: int
    app_id: str
    name: str
    comparison: ComparisonFields | None
    skipped: SkippedFields | None
    cache_hits: int
    stale_cache_hits: int
    live_requests: int
    is_free: bool
    developers: tuple[str, ...] | None
    publishers: tuple[str, ...] | None
    best_offer_comparison: ComparisonFields | None
    best_offers: dict[str, PurchaseOffer] | None
    metadata_source: str | None
    default_prices: dict[str, DefaultPrice] | None
    regional_identity: dict[str, dict[str, object]] | None
    storefront_evidence: dict[str, dict[str, object]] | None
    storefront_status: dict[str, StorefrontStatus] | None
    claim_deadlines: dict[str, int] | None
    price_deadlines: dict[str, int] | None
    offer_deadlines: dict[str, int] | None
    play_deadlines: dict[str, int] | None
    recheck_regions: NotRequired[list[str]]
    manually_added: bool
    creator_ids: NotRequired[list[str]]
    source_summary: str


def network_failure() -> FailureFields:
    return {"state": "failed", "error": NETWORK_ACCESS_MESSAGE,
            "error_code": "network_access_denied", "message": "Server network access blocked."}


def worker_failure(exc: Exception) -> FailureFields:
    """Never include exception strings, URLs, credentials or local paths."""
    if is_network_access_denied(exc):
        return network_failure()
    return {
        "state": "failed",
        "error": ("Could not complete the comparison. Steam or the exchange-rate service may be unavailable. "
                  "Try again shortly."),
        "message": "Comparison could not be completed.",
    }


def discovery_failure(failure: DiscoveryFailure) -> FailureFields:
    fields: FailureFields = {"state": "failed", "error": failure.error}
    if failure.message is not None:
        fields["message"] = failure.message
    if failure.error_code is not None:
        fields["error_code"] = failure.error_code
    return fields


def analysis_message(request: DiscoveryRequest) -> str:
    if request.library:
        return "Comparing owned games by name…" if request.order == "name" else "Comparing owned games in Steam order…"
    if request.creator_request:
        return "Comparing catalog products…"
    if request.order in STEAM_WISHLIST_ORDERS and (request.app_ids is not None or request.identifier == "example"):
        return "Comparing games in saved selection order…"
    return ORDER_MESSAGES[request.order]


def rate_rows(rates: Iterable[ExchangeRate], retrieved: Mapping[str, float], checked_at: datetime) -> list[RateRow]:
    checked = checked_at.astimezone(timezone.utc).isoformat()
    rows: list[RateRow] = []
    for rate in rates:
        timestamp = retrieved.get(rate.currency)
        rows.append({
            "currency": rate.currency, "rate_to_pln": rate.rate_to_pln,
            "effective_date": rate.effective_date, "source": rate.source, "cache_status": rate.cache_status,
            "checked_at_utc": checked,
            "retrieved_at_utc": (datetime.fromtimestamp(timestamp, timezone.utc).isoformat()
                                 if timestamp is not None else None),
        })
    return rows


def rate_warnings(rates: Iterable[ExchangeRate], catalog_warnings: tuple[str, ...]) -> list[str]:
    warnings = list(catalog_warnings)
    if any(rate.cache_status == "stale cache" for rate in rates):
        warnings.append("Exchange-rate refresh failed. Using stale cached rates; check their publication dates below.")
    return warnings


def comparison_row(progress: AnalysisProgress, *, manually_added: bool, creator_ids: list[str] | None) -> ComparisonRow:
    row = asdict(progress)
    row["manually_added"] = manually_added
    if creator_ids is not None:
        row["creator_ids"] = list(creator_ids)
    row["source_summary"] = progress.source_summary
    if progress.skipped:
        # Raw provider reasons may contain private request details.
        row["skipped"]["reason"] = progress.skipped.category.label
    # asdict deep-copies nested data but erases field names from its static type.
    return cast(ComparisonRow, row)


def expire_promotions(row: ComparisonRow, now: float) -> ComparisonRow:
    """Project a snapshot without mutating retained rows or erasing historical evidence."""
    expired = list(row.get("recheck_regions") or ())
    for deadlines in (row.get("claim_deadlines"), row.get("price_deadlines")):
        for country, end in (deadlines or {}).items():
            if now >= end and country not in expired:
                expired.append(country)
    ended = [country for country, end in (row.get("offer_deadlines") or {}).items() if now >= end]
    trials = [country for country, end in (row.get("play_deadlines") or {}).items() if now >= end]
    statuses = dict(row.get("storefront_status") or {})
    if trials:
        for country in trials:
            if country in statuses:
                statuses[country] = {**statuses[country], "play_access": "unknown"}
        row = {**row, "storefront_status": statuses}
    if not expired and not ended:
        return row
    defaults = dict(row.get("default_prices") or {})
    offers = dict(row.get("best_offers") or {})
    for country in ended:
        offers[country] = {"status": "expired"}
        free = country in statuses and statuses[country]["game"]["pricing"] == "free_listing"
        if country not in defaults and country not in expired and not free:
            expired.append(country)
    if statuses:
        for country in set(expired).union(ended):
            if country not in statuses:
                continue
            status = statuses[country].copy()
            status["offer"] = {**status["offer"], "availability": "unknown", "reason": "expired",
                               "pricing": "missing", "promotion": "unknown"}
            if country in expired:
                status["game"] = {**status["game"], "availability": "unknown", "reason": "expired",
                                  "pricing": "missing", "promotion": "unknown"}
            statuses[country] = status
        row = {**row, "storefront_status": statuses}
    if not expired:
        return {**row, "best_offer_comparison": None, "best_offers": offers}
    for country in expired:
        defaults.pop(country, None)
        offers[country] = {"status": "expired"}
    reason = SkipCategory.RECHECK_REQUIRED
    skipped: SkippedFields = {
        "app_id": row["app_id"], "name": row["name"], "category": reason.value,
        "reason": reason.label, "region": expired[0], "retryable": True,
    }
    return {**row, "comparison": None, "best_offer_comparison": None, "is_free": False,
            "default_prices": defaults, "best_offers": offers, "skipped": skipped,
            "recheck_regions": expired}


def offer_warning(rows: Iterable[ComparisonRow]) -> str | None:
    for row in rows:
        offers = row.get("best_offers") or {}
        if any(offer.get("status") in OFFER_FAILURES for offer in offers.values()):
            return "Some Steam best purchase offers could not be retrieved. Default game comparisons remain available."
    return None


def completion(checked: int, *, catalog: bool, partial: bool) -> CompletionFields:
    noun = "products" if catalog else "games"
    return {"state": "partial" if partial else "complete", "message": f"Checked {checked} {noun}."}
