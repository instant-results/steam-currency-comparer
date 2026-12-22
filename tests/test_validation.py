"""Comparison request contracts across the different selection sources."""

import unittest

from steam_price_polisher.web_app import (
    InputError, validate_creator_request, validate_exclusions, validate_library_request, validate_request,
)


class ValidationTests(unittest.TestCase):
    def test_storefront_normalization_is_shared_across_sources(self):
        settings = {"home": " US ", "regions": ["de", " PL "]}
        profile = {"identifier": "76561198000000000", **settings}
        _, wishlist = validate_request(profile)
        _, library = validate_library_request(profile)
        catalog, _ = validate_creator_request({"mode": "featured", **settings})
        self.assertEqual(wishlist.home.region, "us")
        self.assertEqual(wishlist.currencies, ("EUR", "PLN"))
        self.assertEqual(library, wishlist)
        self.assertEqual(catalog, wishlist)

    def test_catalog_and_exclusion_ids_have_different_limits_from_manual_ids(self):
        manual = {"identifier": "selection", "regions": ["us"]}
        validate_request({**manual, "app_ids": ["4294967295"]})
        ids = ["4294967296", "123456789012"]
        with self.assertRaises(InputError):
            validate_request({**manual, "app_ids": ids})
        _, source = validate_creator_request({"mode": "products", "regions": ["us"], "app_ids": ids})
        self.assertEqual(source["app_ids"], ids)
        self.assertEqual(validate_exclusions(ids), ids)
        for invalid in (["1234567890123"], ["10", "10"], [True], [[]]):
            with self.subTest(invalid=invalid), self.assertRaises(InputError):
                validate_exclusions(invalid)

    def test_library_and_wishlist_loading_orders_are_distinct(self):
        profile = {"identifier": "76561198000000000", "regions": ["us"]}
        validate_library_request({**profile, "order": "steam"})
        validate_request({**profile, "order": "discount"})
        with self.assertRaisesRegex(InputError, "wishlist loading order"):
            validate_request({**profile, "order": "steam"})
        with self.assertRaisesRegex(InputError, "Name or Steam"):
            validate_library_request({**profile, "order": "discount"})

    def test_validated_catalog_does_not_share_mutable_memberships_with_payload(self):
        payload = {"mode": "products", "regions": ["us"], "app_ids": ["10"],
                   "catalog_memberships": {"studio": ["10"]}}
        _, source = validate_creator_request(payload)
        payload["app_ids"].clear()
        payload["catalog_memberships"]["studio"].clear()
        self.assertEqual(source["app_ids"], ["10"])
        self.assertEqual(source["catalog_memberships"], {"studio": ["10"]})
