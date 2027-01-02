"""Bounded StoreQuery discovery. Returned listings are hints, never price observations."""

import json
from collections import OrderedDict
from collections.abc import Sequence
from urllib.parse import urlencode

from .cache_policy import SEARCH_TTL
from .storefront_evidence import ListingEvidence, listing_evidence


PAGE_SIZE = 50
type ChildListings = dict[str, ListingEvidence]


class ChildQueryCache:
    """Short-lived complete query results shared by the single pricing worker.

    A cached empty result avoids a repeated search. It has no availability
    meaning and never suppresses a link from StoreBrowse or search suggestions.
    """

    def __init__(self) -> None:
        self._entries: OrderedDict[tuple[str, str], tuple[float, ChildListings]] = OrderedDict()

    def get(self, country: str, parent: str, now: float) -> ChildListings | None:
        entry = self._entries.get((country, parent))
        return entry[1] if entry and 0 <= now - entry[0] < SEARCH_TTL else None

    def remember(self, country: str, parents: Sequence[str], listings: ChildListings, now: float) -> None:
        grouped: dict[str, ChildListings] = {key: {} for key in parents}
        for child, listing in listings.items():
            grouped[str(listing.parent_app_id)][child] = listing
        for parent, links in grouped.items():
            # Bound memory even for unusual parents with many releases.
            if len(links) > PAGE_SIZE:
                continue
            key = country, parent
            self._entries[key] = now, links
            self._entries.move_to_end(key)
            if len(self._entries) > 1024:
                self._entries.popitem(last=False)


def query_url(parents: Sequence[str], country: str, start: int) -> str:
    payload = {
        "query_name": "regional_game_comparison",
        "query": {"start": start, "count": PAGE_SIZE, "filters": {
            "parent_appids": [int(parent) for parent in parents],
            "type_filters": {"include_games": True},
        }},
        "context": {"country_code": country.upper(), "language": "english"},
        "data_request": {"include_basic_info": True, "include_best_purchase_option": False},
    }
    return "https://api.steampowered.com/IStoreQueryService/Query/v1/?" + urlencode({
        "input_json": json.dumps(payload, separators=(",", ":"))})


def _app_id(value: object) -> bool:
    return type(value) is int and 0 < value < 2**32


def child_listing(item: object) -> tuple[str, ListingEvidence] | None:
    if (not isinstance(item, dict) or type(item.get("item_type")) is not int or item["item_type"] != 0
            or type(item.get("success")) is not int or item["success"] != 1
            or not _app_id(item.get("id")) or not _app_id(item.get("appid")) or item["id"] != item["appid"]):
        return None
    listing = listing_evidence(item, 1)
    if not listing.parent_app_id or listing.parent_app_id == item["id"]:
        return None
    return str(item["id"]), listing


def parse_page(payload: object, parents: Sequence[str], start: int) -> tuple[int, ChildListings] | None:
    """Reject incomplete pages. A missing sibling could make a match ambiguous."""
    response = payload.get("response") if isinstance(payload, dict) else None
    if not isinstance(response, dict) or not isinstance(response.get("metadata"), dict):
        return None
    meta = response["metadata"]
    total, offset, count = meta.get("total_matching_records"), meta.get("start"), meta.get("count")
    ids, items = response.get("ids", []), response.get("store_items", [])
    if (type(total) is not int or total < start or type(offset) is not int or offset != start
            or type(count) is not int or count != min(PAGE_SIZE, total - start)
            or not isinstance(ids, list) or not isinstance(items, list) or len(ids) != count or len(items) != count):
        return None
    expected = {str(entry["appid"]) for entry in ids if isinstance(entry, dict) and _app_id(entry.get("appid"))}
    if len(expected) != count:
        return None
    result: ChildListings = {}
    for item in items:
        child = child_listing(item)
        if not child:
            return None
        app_id, listing = child
        if app_id not in expected or app_id in result or str(listing.parent_app_id) not in parents:
            return None
        result[app_id] = listing
    return total, result
