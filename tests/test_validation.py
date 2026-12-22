"""Comparison request contracts across the different selection sources."""

import unittest

from steam_price_polisher.validation import (
    InputError, validate_catalog_removal, validate_creator_request, validate_creator_search,
    validate_currency_change, validate_exclusions, validate_game_search, validate_library_request,
    validate_request, validate_submission, validate_title_removal,
)


class ValidationTests(unittest.TestCase):
    def test_submission_defaults_and_explicit_selection_are_source_specific(self):
        profile = {"identifier": "76561198000000000", "regions": ["us"]}
        library = validate_submission(profile, "library")
        self.assertTrue(library["library"])
        self.assertEqual(library["order"], "name")
        self.assertEqual(validate_submission({**profile, "order": "steam"}, "library")["order"], "priority")
        catalog = validate_submission({"mode": "products", "regions": ["us"], "app_ids": ["20"]}, "creators")
        self.assertEqual(catalog["creator_request"]["app_ids"], ["20"])
        self.assertIsNone(catalog["app_ids"])
        manual = validate_submission({**profile, "app_ids": ["10", "20"], "added_app_ids": ["20"],
                                      "excluded_app_ids": ["10"], "offer_basis": "best"}, "wishlist")
        self.assertEqual(manual["app_ids"], ("10", "20"))
        self.assertEqual(manual["added_app_ids"], ("20",))
        self.assertEqual(manual["excluded_app_ids"], ("10",))
        self.assertEqual(manual["offer_basis"], "best")

    def test_currency_changes_only_accept_exclusions_for_wishlists(self):
        payload = {"regions": ["us"], "excluded_app_ids": ["10"]}
        config, exclusions = validate_currency_change(payload, wishlist=True)
        self.assertEqual(config.home.region, "pl")
        self.assertEqual(exclusions, ["10"])
        with self.assertRaises(InputError):
            validate_currency_change(payload, wishlist=False)
        with self.assertRaises(InputError):
            validate_currency_change({**payload, "identifier": "example"}, wishlist=True)

    def test_cleanup_limits_are_specific_to_the_operation(self):
        ids = [str(n) for n in range(1, 1002)]
        self.assertEqual(validate_title_removal({"app_ids": ids}), ids)
        self.assertEqual(validate_catalog_removal({"catalog_ids": ["studio"]}), (["studio"], []))
        with self.assertRaisesRegex(InputError, "1,000"):
            validate_catalog_removal({"catalog_ids": ["studio"], "app_ids": ids})
        with self.assertRaises(InputError):
            validate_title_removal({"app_ids": []})

    def test_only_creator_search_accepts_a_role(self):
        payload = {"query": "  Łódź  ", "home": "pl", "role": "developer"}
        self.assertEqual(validate_creator_search(payload), ("Łódź", "pl", "developer"))
        with self.assertRaises(InputError):
            validate_game_search(payload)
        for validate in (validate_game_search, validate_creator_search):
            with self.assertRaises(InputError):
                validate({"query": "Łódź", "home": []})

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
