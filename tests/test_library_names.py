"""Display titles must follow unresolved gaps without affecting identity or price."""
from unittest import TestCase

from steam_price_polisher.analysis import AnalysisRunner
from steam_price_polisher.cache_policy import CREDITS
from steam_price_polisher.http_client import HttpClientError
from steam_price_polisher.library_names import LibraryNames
from steam_price_polisher.models import WishlistItem
from steam_price_polisher.results import comparison_row
from tests.test_child_discovery import child, page, request
from tests.test_product_identity import DE, PL, US, IdentityFixture, game
from tests.test_storefront_evidence import package, quote


class LibraryNameTests(IdentityFixture):
    def setUp(self):
        super().setUp()
        self.names = LibraryNames()
        self.requests = []
        self.response = {"response": {"apps": [{"appid": 1, "name": "Example RHCP"}]}}

    def get_json(self, url):
        if "/ICommunityService/GetApps/" not in url:
            return super().get_json(url)
        self.requests.append(request(url))
        if isinstance(self.response, Exception):
            raise self.response
        return self.response

    def rows(self, *ids):
        service = self.service()
        service.library_names = self.names
        runner = AnalysisRunner(service, home=PL, alternatives=(DE, US))
        return list(runner.run([WishlistItem(key) for key in ids], {"EUR": 1, "USD": 1}))

    def test_complete_comparisons_keep_store_names_in_both_directions(self):
        self.child_query = lambda body: page(child())
        self.names.remember(["1"], self.response, self.now)
        for selected in ("1", "2"):
            row, = self.rows(selected)
            self.assertEqual(row.name, "Example")
            self.assertIsNotNone(row.comparison)
            self.assertEqual(row.storefront_evidence["pl"].app_id, "1")
            self.assertEqual(row.storefront_evidence["us"].app_id, "2")
        self.assertEqual(self.requests, [])

    def test_one_batch_for_only_unresolved_ids_with_multiple_countries(self):
        self.games["pl", "1"] = game(1)
        for region, currency in [("pl", "PLN"), ("us", "USD"), ("de", "EUR")]:
            self.games[region, "3"] = game(3)
            self.prices[region, "3"] = quote(200, currency)
        self.response["response"]["apps"].insert(0, {"appid": 2, "name": "Example (ROW)"})
        a, b, c = self.rows("1", "3", "2")
        self.assertEqual(self.requests, [{"appids": [1, 2], "language": 0}])
        self.assertEqual([a.name, b.name, c.name], ["Example RHCP", "Example", "Example (ROW)"])
        self.assertEqual(a.live_requests, len(self.calls) + 1)
        self.assertEqual(a.storefront_evidence["pl"].listing.value.name, "Example")
        self.assertFalse(a.regional_identity)
        self.assertEqual(a.storefront_status["us"]["game"]["availability"], "restricted")
        record = comparison_row(a, manually_added=True, creator_ids=["studio", "publisher"])
        self.assertEqual(record["app_id"], "1")
        self.assertEqual(record["name"], record["skipped"]["name"])
        self.assertEqual(record["creator_ids"], ["studio", "publisher"])
        self.assertTrue(record["manually_added"])
        self.assertEqual(self.rows("1")[0].name, "Example RHCP")
        self.assertEqual(len(self.requests), 1)

    def test_no_lookup_for_free_package_only_or_failed_request(self):
        self.games["de", "1"] = game(1, is_free=True)
        self.games["us", "1"] = game(1, best_purchase_option=package(final_price_in_cents="150"))
        self.rows("1")
        self.assertFalse(self.requests)
        self.prices["pl", "1"] = quote(200, "USD")
        self.now += 4000
        self.rows("1")
        self.assertFalse(self.requests)

    def test_failure_does_not_change_prices_or_prevent_recovery(self):
        self.games["pl", "1"] = game(1)
        reply = self.response
        self.response = HttpClientError("Unavailable", transient=True)
        first, = self.rows("1")
        self.assertEqual(first.name, "Example")
        self.response = reply
        again, = self.rows("1")
        self.assertEqual(again.name, "Example RHCP")
        self.assertEqual(first.default_prices["pl"]["amount"], again.default_prices["pl"]["amount"])
        self.assertEqual(first.skipped.category, again.skipped.category)
        self.assertEqual(len(self.requests), 2)


class LibraryNameCacheTests(TestCase):
    def test_accept_only_unique_requested_ids_and_valid_titles(self):
        names = LibraryNames()
        names.remember(["1", "2", "3", "4"], {"response": {"apps": [
            {"appid": True, "name": "Wrong"}, {"appid": 2, "name": "One"},
            {"appid": 2, "name": "Two"}, {"appid": 3, "name": "Bad\nname"},
            {"appid": 4, "name": "Łódź (PL)"}, {"appid": 5, "name": "Unrequested"},
        ]}}, 0)
        for key in ("1", "2", "3", "5"):
            self.assertIsNone(names.get(key, 1))
        self.assertEqual(names.get("4", 1), "Łódź (PL)")
        self.assertIsNone(names.get("4", CREDITS.fresh))
