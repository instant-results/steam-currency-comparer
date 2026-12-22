"""Build public comparison fields without accessing job state, HTTP or storage."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import asdict
from datetime import datetime, timezone

from .analysis import AnalysisProgress, STEAM_WISHLIST_ORDERS
from .discovery import DiscoveryFailure, DiscoveryRequest
from .http_client import NETWORK_ACCESS_MESSAGE, is_network_access_denied
from .models import ExchangeRate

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


def network_failure() -> dict:
    return {"state": "failed", "error": NETWORK_ACCESS_MESSAGE,
            "error_code": "network_access_denied", "message": "Server network access blocked."}


def worker_failure(exc: Exception) -> dict:
    """Never include exception strings, URLs, credentials or local paths."""
    if is_network_access_denied(exc):
        return network_failure()
    return {
        "state": "failed",
        "error": ("Could not complete the comparison. Steam or the exchange-rate service may be unavailable. "
                  "Try again shortly."),
        "message": "Comparison could not be completed.",
    }


def discovery_failure(failure: DiscoveryFailure) -> dict:
    fields = {"state": "failed", "error": failure.error}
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


def rate_rows(rates: Iterable[ExchangeRate], retrieved: Mapping[str, float], checked_at: datetime) -> list[dict]:
    checked = checked_at.astimezone(timezone.utc).isoformat()
    rows = []
    for rate in rates:
        timestamp = retrieved.get(rate.currency)
        rows.append({
            **asdict(rate),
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


def comparison_row(progress: AnalysisProgress, *, manually_added: bool, creator_ids: list[str] | None) -> dict:
    row = asdict(progress)
    row["manually_added"] = manually_added
    if creator_ids is not None:
        row["creator_ids"] = list(creator_ids)
    row["source_summary"] = progress.source_summary
    if progress.skipped:
        # Raw provider reasons may contain private request details.
        row["skipped"]["reason"] = progress.skipped.category.label
    return row


def offer_warning(rows: Iterable[dict]) -> str | None:
    for row in rows:
        offers = row.get("best_offers") or {}
        if any(offer.get("status") in OFFER_FAILURES for offer in offers.values()):
            return "Some Steam best purchase offers could not be retrieved. Default game comparisons remain available."
    return None


def completion(checked: int, *, catalog: bool, partial: bool) -> dict:
    noun = "products" if catalog else "games"
    return {"state": "partial" if partial else "complete", "message": f"Checked {checked} {noun}."}
