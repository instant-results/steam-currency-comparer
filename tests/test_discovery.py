"""Selection rules independent of the worker, WSGI routes and price providers."""

import unittest
from unittest.mock import Mock

from steam_price_polisher.discovery import DiscoveryFailure, DiscoveryRequest, DiscoveryResult, discover
from steam_price_polisher.models import WishlistFailure, WishlistItem, WishlistResult


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.steam = Mock()
        self.client = Mock()
        self.check = Mock()
        self.catalogs = Mock()

    def resolve(self, order="priority", **options):
        request = DiscoveryRequest(identifier="76561198000000000", home="pl", order=order, **options)
        return discover(request, steam=self.steam, client=self.client, catalogs=self.catalogs,
                        creator_search=Mock(), max_games=1000, has_api_key=False, check_cancelled=self.check)

    def test_currency_selection_takes_precedence_over_manual_ids_and_steam_order(self):
        previous = DiscoveryResult((WishlistItem("20"), WishlistItem("10")), warnings=("Cached page",))
        result = self.resolve(order="review_score", previous=previous, app_ids=("10",), added_app_ids=("30",))
        self.assertEqual(result, previous)
        self.assertEqual(self.steam.mock_calls, [])
        self.client.assert_not_called()

    def test_order_failure_stops_discovery_before_manual_additions(self):
        self.steam.get_wishlist.return_value = WishlistResult((WishlistItem("10"),), "fixture")
        self.steam.get_wishlist_order.return_value = WishlistResult((), "fixture", failure=WishlistFailure.REQUEST)
        result = self.resolve(order="top_selling", added_app_ids=("20",))
        self.assertIsInstance(result, DiscoveryFailure)
        self.assertEqual(result.error_code, "request")
        self.assertEqual(self.check.call_count, 2)

    def test_catalog_cleanup_preserves_shared_products_and_source_memberships(self):
        result = self.resolve(creator_request={
            "mode": "products", "app_ids": ["10", "20", "30"],
            "catalog_memberships": {"studio": ["10", "20"], "publisher": ["20", "30"]},
        })
        removed = {"studio"}
        self.assertEqual(result.orphaned(removed), {"10"})
        selected = result.filtered(result.orphaned(removed) | {"30"}, removed)
        self.assertEqual(selected.items, (WishlistItem("20"),))
        self.assertEqual(selected.memberships, {"20": ["publisher"]})
        self.assertEqual(result.memberships["20"], ["studio", "publisher"])

    def test_filtering_stale_page_does_not_mutate_provider_data(self):
        page = {"source": "stale cache", "products": [{"app_id": "10", "name": "Game"}], "next_start": 12}
        self.catalogs.get_page.return_value = page
        result = self.resolve(creator_request={"mode": "catalog", "creator_id": "supergiant", "start": 0})
        filtered = result.filtered({"10"}, set())
        self.assertEqual(filtered.catalogs["supergiant"]["products"], [])
        self.assertEqual(filtered.catalogs["supergiant"]["next_start"], 12)
        self.assertIn("cached", filtered.warnings[0])
        self.assertEqual(len(page["products"]), 1)
