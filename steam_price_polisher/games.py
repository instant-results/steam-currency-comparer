"""Anonymous, bounded Steam game discovery; prices use the existing batch worker."""
import json
import threading
from collections.abc import Callable
from typing import TypedDict
from urllib.parse import urlencode

from .cache_policy import SEARCH_TTL
from .child_discovery import ChildListings, child_listing
from .http_client import HttpClientError, JsonHttpClient


class GameResults(TypedDict):
    games: list[dict[str, str]]


class GameSearch:
    def __init__(self, clock: Callable[[], float]) -> None:
        self.clock = clock
        self.cache: dict[tuple[str, str], tuple[float, GameResults, ChildListings]] = {}
        self.lock = threading.Lock()

    def child_listings(self, country: str) -> ChildListings:
        # Snapshot completed entries without waiting on the HTTP search lock.
        now = self.clock()
        children: ChildListings = {}
        for (_, region), (when, _, listings) in self.cache.copy().items():
            if region == country and 0 <= now - when < SEARCH_TTL:
                children.update(listings)
        return children

    def search(self, client: JsonHttpClient, query: object, country: str) -> GameResults:
        if (not isinstance(query, str) or not 2 <= len(query.strip()) <= 100
                or any(ord(c) < 32 or 0xD800 <= ord(c) <= 0xDFFF for c in query)):
            raise ValueError("Enter a game name between 2 and 100 characters.")
        query = query.strip()
        key = (query.casefold(), country)
        cached = self.cache.get(key)
        if cached and 0 <= self.clock() - cached[0] < SEARCH_TTL:
            return cached[1]
        payload = {"search_term": query, "max_results": 20, "search_creators": False,
                   "context": {"language": "english", "country_code": country.upper()},
                   "data_request": {"include_basic_info": True}}
        data = client.get_json("https://api.steampowered.com/IStoreQueryService/SearchSuggestions/v1/?" +
                               urlencode({"input_json": json.dumps(payload)}))
        response = data.get("response") if isinstance(data, dict) else None
        if not isinstance(response, dict) or not isinstance(response.get("metadata"), dict):
            raise HttpClientError("Invalid game search response", invalid_response=True)
        items = response.get("store_items", [])
        if not isinstance(items, list) or len(items) > 50:
            raise HttpClientError("Invalid game search response", invalid_response=True)
        found = {}
        for item in items:
            if not isinstance(item, dict) or item.get("item_type") != 0 or item.get("success") != 1:
                continue
            ident, name = item.get("id"), item.get("name")
            if type(ident) is not int or not 0 < ident <= 4294967295 or not isinstance(name, str) or not 0 < len(name.strip()) <= 300:
                continue
            found[str(ident)] = {"app_id": str(ident), "name": name.strip(),
                "kind": {0: "Game", 4: "DLC", 11: "Soundtrack"}.get(item.get("type", -1), "Steam app")}
        result: GameResults = {"games": list(found.values())[:20]}
        if len(self.cache) >= 128:
            self.cache.pop(next(iter(self.cache)))
        children = dict(child for item in items if (child := child_listing(item)))
        self.cache[key] = (self.clock(), result, children)
        return result
