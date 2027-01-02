"""Optional English display titles for games with unresolved regional coverage."""

import json
from collections import OrderedDict
from collections.abc import Sequence
from urllib.parse import urlencode

from .availability import free_listing
from .cache_policy import CREDITS
from .product_identity import fresh
from .storefront_evidence import StorefrontEvidence


def has_gap(facts: StorefrontEvidence, now: float) -> bool:
    """Use the effective app after matching. A failed request is inconclusive."""
    listing, quote, terms = facts.listing.value, facts.quote.value, facts.offer.value
    return bool(listing and quote and terms
                and fresh(facts.listing, now) and fresh(facts.quote, now) and fresh(facts.offer, now)
                and quote.final is None and terms.status in ("missing", "access_denied")
                and not free_listing(facts, now))


def names_url(ids: Sequence[str]) -> str:
    payload = {"appids": [int(key) for key in ids], "language": 0}
    return "https://api.steampowered.com/ICommunityService/GetApps/v1/?" + urlencode({
        "input_json": json.dumps(payload, separators=(",", ":"))})


class LibraryNames:
    """Shared by the pricing worker. Keep titles separate from storefront evidence."""

    def __init__(self) -> None:
        self._entries: OrderedDict[str, tuple[float, str]] = OrderedDict()

    def get(self, app_id: str, now: float) -> str | None:
        entry = self._entries.get(app_id)
        return entry[1] if entry and 0 <= now - entry[0] < CREDITS.fresh else None

    def remember(self, ids: Sequence[str], payload: object, now: float) -> None:
        response = payload.get("response") if isinstance(payload, dict) else None
        apps = response.get("apps") if isinstance(response, dict) else None
        if not isinstance(apps, list):
            return
        found: dict[str, str | None] = {}
        for app in apps:
            if not isinstance(app, dict) or type(app.get("appid")) is not int:
                continue
            key, name = str(app["appid"]), app.get("name")
            if key not in ids:
                continue
            if (key in found or not isinstance(name, str) or not 1 <= len(name.strip()) <= 300
                    or any(not c.isprintable() and c != "\u00a0" for c in name)):
                found[key] = None
            else:
                found[key] = name.strip()
        for key, title in found.items():
            if title:
                self._entries[key] = now, title
                self._entries.move_to_end(key)
        while len(self._entries) > 4096:
            self._entries.popitem(last=False)
