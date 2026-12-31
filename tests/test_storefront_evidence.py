"""Offline evidence checks for the two existing regional requests."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

from steam_price_polisher.analysis import AnalysisRunner
from steam_price_polisher.batching import (
    CachedBatchPriceService, SteamBatchProvider, parse_browse, parse_prices,
)
from steam_price_polisher.cache import SQLiteCache
from steam_price_polisher.configuration import RegionConfig
from steam_price_polisher.http_client import HttpClientError, JsonHttpClient
from steam_price_polisher.models import DiscountEvidence, RegionalPriceResult, SkipCategory, StorePrice, WishlistItem
from steam_price_polisher.steam_access import SteamProtocolError, SteamRegionMismatchError
from steam_price_polisher.storefront_evidence import FreeWeekend


PL = RegionConfig("pl", "PLN")
US = RegionConfig("us", "USD")


def quote(amount=1200, currency="PLN", discount=0):
    return {"success": True, "data": {"price_overview": {
        "currency": currency, "initial": amount, "final": amount, "discount_percent": discount,
    }}}


def item(app=1, **fields):
    return {"id": app, "appid": app, "success": 1, "name": "Example", **fields}


def browse(*items):
    return {"response": {"store_items": list(items)}}


def package(**fields):
    return {"packageid": 10, "purchase_option_name": "Package", "original_price_in_cents": "1200",
            "final_price_in_cents": "0", **fields}


class StorefrontEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.now = 10_000
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)

    def service(self, *responses):
        self.http = Mock(spec=JsonHttpClient)
        self.http.get_json.side_effect = responses
        self.cache = SQLiteCache(Path(self.directory.name) / "cache.db", clock=lambda: self.now)
        return CachedBatchPriceService(SteamBatchProvider(self.http), self.cache, clock=lambda: self.now)

    def test_promotional_packages_preserve_both_discount_reports_and_raw_amounts(self):
        prices = {"1": quote(1200, discount=100), "2": quote(1500, discount=100)}
        for price in prices.values():
            price["data"]["price_overview"]["final_formatted"] = "Free"
        offers = [
            item(app, visible=True, is_free=True, is_free_temporarily=True, best_purchase_option=package(
                packageid=app + 10, original_price_in_cents=str(amount), discount_pct=reported,
                is_free_to_keep=True, free_to_keep_ends=self.now + 60, free_to_keep_base_package=app + 20,
            ))
            for app, amount, reported in [(1, 1200, 0), (2, 1500, 100)]
        ]
        service = self.service(prices, browse(*reversed(offers)))
        service.prepare(["1", "2"], [PL])
        for app, amount, reported in [(1, 1200, 0), (2, 1500, 100)]:
            with self.subTest(app=app):
                lookup = service.get_regional_price(str(app), "pl", "PLN")
                facts = lookup.evidence
                self.assertEqual((facts.app_id, facts.country, facts.expected_currency), (str(app), "pl", "PLN"))
                raw = facts.quote.value
                self.assertEqual((raw.initial, raw.final, raw.currency, raw.final_formatted),
                                 (amount, amount, "PLN", "Free"))
                self.assertEqual(raw.discount, DiscountEvidence(100, 0, "inconsistent_percentage"))
                self.assertTrue(facts.listing.value.is_free)
                self.assertTrue(facts.listing.value.is_free_temporarily)
                terms = facts.offer.value
                self.assertEqual((terms.kind, terms.id, terms.free_to_keep_base_package),
                                 ("package", app + 10, app + 20))
                self.assertEqual((terms.original_price_in_cents, terms.final_price_in_cents), (str(amount), "0"))
                self.assertEqual((terms.discount.reported, terms.discount.calculated), (reported, 100))
                self.assertTrue(terms.is_free_to_keep)
                self.assertEqual(terms.free_to_keep_ends, self.now + 60)
                self.assertEqual(facts.offer.valid_until, self.now + 60)
                self.assertEqual(facts.quote.observed_at, self.now)
                self.assertIsNone(terms.must_purchase_as_set)
        self.assertEqual(self.http.get_json.call_count, 2)

    def test_access_denied_preserves_each_flag_independently(self):
        for fields, visible, restricted in [
            ({"visible": False, "unvailable_for_country_restriction": True}, False, True),
            ({"visible": False}, False, None),
            ({}, None, None),
            ({"unvailable_for_country_restriction": False}, None, False),
        ]:
            with self.subTest(fields=fields):
                result = parse_browse(browse(item(success=15, **fields)), ["1"], "be", "EUR")["1"]
                listing = result["listing"]
                self.assertEqual((listing.result_code, listing.name), (15, "Example"))
                self.assertIs(listing.visible, visible)
                self.assertIs(listing.country_restricted, restricted)
                self.assertIsNone(listing.is_free)
                self.assertEqual(result["offer_evidence"].status, "access_denied")
        mismatch = browse(item(success=15, appid=2, unvailable_for_country_restriction=True))
        self.assertIsInstance(parse_browse(mismatch, ["1"], "be", "EUR")["1"], SteamProtocolError)

    def test_failed_empty_and_zero_are_distinct(self):
        prices = parse_prices({"1": {"success": False}, "2": {"success": True, "data": []},
                               "3": quote(0)}, ["1", "2", "3"], "pl", "PLN")
        self.assertFalse(prices["1"].quote.success)
        self.assertIsNone(prices["1"].quote.final)
        self.assertTrue(prices["2"].quote.success)
        self.assertIsNone(prices["2"].quote.final)
        self.assertEqual(prices["3"].quote.final, 0)
        self.assertIsNone(prices["3"].quote.discount.calculated)
        listings = parse_browse(browse(item(), item(2, is_free=False)), ["1", "2"], "pl", "PLN")
        self.assertIsNone(listings["1"]["listing"].is_free)
        self.assertIs(listings["2"]["listing"].is_free, False)
        self.assertEqual(listings["2"]["offer_evidence"].status, "missing")

    def test_trial_parent_release_and_subscription_are_independent(self):
        payload = browse(item(
            is_coming_soon=True, unlisted=False, free_weekend={"start_time": 50, "end_time": 100, "appid": 1},
            related_items={"parent_appid": 2, "dlc_parent_appids": [2, 3]},
            best_purchase_option=package(recurrence_info={"billing_agreement_type": 1},
                                         must_purchase_as_set=False, is_free_to_keep=False),
        ))
        result = parse_browse(payload, ["1"], "pl", "PLN")["1"]
        listing, terms = result["listing"], result["offer_evidence"]
        self.assertEqual(listing.free_weekend, FreeWeekend(50, 100, 1))
        self.assertEqual((listing.parent_app_id, listing.dlc_parent_app_ids), (2, (2, 3)))
        self.assertTrue(listing.is_coming_soon)
        self.assertIs(listing.unlisted, False)
        self.assertEqual(terms.status, "subscription_unsupported")
        self.assertTrue(terms.recurring)
        self.assertIs(terms.is_free_to_keep, False)
        self.assertIs(terms.must_purchase_as_set, False)

    def test_ambiguous_references_and_invalid_flags_do_not_become_savings_or_claims(self):
        for extra, reference in [({"hide_discount_pct_for_compliance": True}, "compliance"),
                                 ({"packageid": 0, "bundleid": 23}, "bundle")]:
            option = package(**extra, discount_pct=100, is_free_to_keep="true", free_to_keep_ends=True)
            payload = browse(item(best_purchase_option=option))
            terms = parse_browse(payload, ["1"], "pl", "PLN")["1"]["offer_evidence"]
            self.assertEqual(terms.reference, reference)
            self.assertEqual(terms.original_price_in_cents, "1200")
            self.assertEqual(terms.discount, DiscountEvidence(100, None, "missing_reference"))
            self.assertIsNone(terms.is_free_to_keep)
            self.assertIsNone(terms.free_to_keep_ends)

    def test_wrong_currency_keeps_the_browse_response_and_rejects_the_price(self):
        service = self.service({"1": quote(currency="USD")}, browse(item(best_purchase_option=package())))
        service.prepare(["1"], [PL])
        with self.assertRaises(SteamRegionMismatchError):
            service.get_regional_price("1", "pl", "PLN")
        facts = service.storefront_evidence("1", "pl")
        self.assertEqual((facts.expected_currency, facts.quote.value.currency), ("PLN", "USD"))
        self.assertEqual(facts.quote.failure, SkipCategory.REGION_MISMATCH)
        self.assertIs(facts.quote.retryable, False)
        self.assertEqual(facts.offer.value.id, 10)
        self.assertIsNone(self.cache.get_price("1", "pl", "PLN"))

    def test_failed_source_does_not_remove_the_other_observation(self):
        timeout = HttpClientError("Timeout", transient=True)
        service = self.service(timeout, browse(item(is_free=True)), {"1": quote(currency="USD")}, {})
        service.prepare(["1"], [PL, US])
        pl = service.storefront_evidence("1", "pl")
        self.assertTrue(pl.listing.value.is_free)
        self.assertEqual(pl.quote.failure, SkipCategory.TEMPORARY_FAILURE)
        self.assertTrue(pl.quote.retryable)
        us = service.storefront_evidence("1", "us")
        self.assertEqual(us.quote.value.final, 1200)
        self.assertEqual(us.listing.failure, SkipCategory.INVALID_RESPONSE)
        self.assertIs(us.offer.retryable, False)

    def test_invalid_offer_leaves_valid_listing_and_quote_intact(self):
        service = self.service({"1": quote()}, browse(item(visible=True, best_purchase_option=package(
            final_price_in_cents=False, is_free_to_keep="true"))))
        service.prepare(["1"], [PL])
        facts = service.storefront_evidence("1", "pl")
        self.assertEqual(facts.offer.failure, SkipCategory.INVALID_RESPONSE)
        self.assertIsNone(facts.offer.value.is_free_to_keep)
        self.assertTrue(facts.listing.value.visible)
        self.assertEqual(facts.quote.value.final, 1200)

    def test_prefetch_baseline_and_offer_mode_preserve_the_same_country_facts(self):
        service = self.service(
            browse(item(is_free=True, best_purchase_option=package())), {"1": quote()},
            {"1": {"success": False}}, browse(item(success=15, unvailable_for_country_restriction=True)),
        )
        original = {}
        for home, other, basis, order in [(PL, US, "game", "name"), (US, PL, "best", "price")]:
            runner = AnalysisRunner(service, home=home, alternatives=(other,))
            list(runner.run([WishlistItem("1")], {other.currency: 1}, order=order, offer_basis=basis))
            for country in ("pl", "us"):
                record = service.storefront_evidence("1", country)
                facts = record.quote.value, record.listing.value, record.offer.value
                self.assertEqual(original.setdefault(country, facts), facts)
        self.assertTrue(original["pl"][1].is_free)
        self.assertTrue(original["us"][1].country_restricted)
        denied = service.storefront_evidence("1", "us")
        self.assertEqual(denied.listing.failure, "access_denied")
        self.assertIs(denied.listing.retryable, False)
        self.assertEqual(self.http.get_json.call_count, 4)

    def test_legacy_cache_never_invents_original_fields_or_forces_refresh(self):
        service = self.service()
        price = StorePrice("pl", "PLN", 12, 12, 0, discount_calculated=True)
        self.cache.put_price("1", "pl", "PLN", RegionalPriceResult.available(price, "Example"))
        self.cache.put_observation("metadata", "1", "pl", {"unavailable": True})
        self.cache.put_observation("offer", "1", "pl", {"status": "unavailable", "currency": "PLN"})
        service.prepare(["1"], [PL])
        facts = service.storefront_evidence("1", "pl")
        for observation in (facts.quote, facts.listing, facts.offer):
            self.assertEqual(observation.origin, "cache")
            self.assertEqual(observation.observed_at, self.now)
            self.assertIsNone(observation.value)
        self.http.get_json.assert_not_called()

    def test_failed_refresh_keeps_the_old_time_separate(self):
        timeout = HttpClientError("Timeout", transient=True)
        service = self.service({"1": quote()}, browse(item()), timeout, timeout)
        service.prepare(["1"], [PL])
        first = service.storefront_evidence("1", "pl")
        self.now += 3601
        service.prepare(["1"], [PL])
        latest = service.storefront_evidence("1", "pl")
        self.assertEqual(latest.quote.origin, "stale cache")
        self.assertEqual(latest.quote.observed_at, first.quote.observed_at)
        self.assertEqual(latest.quote.failed_at, self.now)
        self.assertEqual(latest.offer.origin, "stale cache")
        self.assertEqual(latest.listing.origin, "stale cache")
        self.assertEqual(service.metadata["1", "pl"]["source"], "cache")
        self.assertTrue(latest.offer.retryable)
