"""Offline storefront classification using both existing regional requests."""

import tempfile
import unittest
from itertools import permutations
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from steam_price_polisher.analysis import AnalysisRunner
from steam_price_polisher.availability import classify
from steam_price_polisher.batching import CachedBatchPriceService, SteamBatchProvider
from steam_price_polisher.cache import SQLiteCache
from steam_price_polisher.configuration import ComparisonConfig, RegionConfig
from steam_price_polisher.http_client import HttpClientError, JsonHttpClient
from steam_price_polisher.jobs import Job, RetainedRows
from steam_price_polisher.models import WishlistItem
from steam_price_polisher.results import comparison_row, expire_promotions
from tests.test_storefront_evidence import PL, US, browse, item, package, quote


DE = RegionConfig("de", "EUR")
EMPTY = {"success": True, "data": []}
FAILED = {"success": False}
NOW = 100_000


def timeout():
    return HttpClientError("Timeout", transient=True)


class AvailabilityTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.now = NOW

    def service(self, *responses, name="test"):
        http = Mock(spec=JsonHttpClient)
        http.get_json.side_effect = responses
        cache = SQLiteCache(self.directory / name, clock=lambda: self.now)
        return CachedBatchPriceService(SteamBatchProvider(http), cache, clock=lambda: self.now)

    def row(self, service, regions=(PL, US), app="1", **kwargs):
        runner = AnalysisRunner(service, home=regions[0], alternatives=regions[1:])
        progress = next(runner.run([WishlistItem(app)], {r.currency: 1 for r in regions}, **kwargs))
        return comparison_row(progress, manually_added=False, creator_ids=None)

    def test_free_restricted_pair_and_bare_denial_in_same_currency(self):
        # The Belgian sample exercises the provider without adding a storefront to the picker.
        service = self.service({"1599340": EMPTY}, browse(item(1599340, visible=True, is_free=True)),
                               {"1599340": FAILED}, browse(item(1599340, success=15, visible=False,
                                                              unvailable_for_country_restriction=True)),
                               {"1599340": FAILED}, browse(item(1599340, success=15, visible=False)))
        regions = [DE, SimpleNamespace(region="be", currency="EUR"), SimpleNamespace(region="fr", currency="EUR")]
        service.prepare(["1599340"], regions)
        statuses = []
        for region in regions:
            facts = service.storefront_evidence("1599340", region.region)
            selected = service.best_offers("1599340", regions)[region.region]
            statuses.append(classify(facts, None, selected, NOW)["game"])
        free, restricted, denied = statuses
        self.assertEqual((free["availability"], free["pricing"]), ("available", "free_listing"))
        self.assertEqual((restricted["availability"], restricted["pricing"]), ("restricted", "missing"))
        self.assertEqual((denied["availability"], denied["reason"]), ("unknown", "access_denied"))

    def test_store_order_does_not_change_fresh_failed_or_restricted_results(self):
        for other, expected in [
            (({"1": quote(currency="USD")}, timeout()), "available"),
            ((timeout(), timeout()), "unknown"),
            (({"1": FAILED}, browse(item(success=15, unvailable_for_country_restriction=True))), "restricted"),
        ]:
            responses = {PL: ({"1": EMPTY}, browse(item(is_free=True))),
                         DE: (timeout(), browse(item(best_purchase_option=package(final_price_in_cents="900")))),
                         US: other}
            previous = None
            for index, order in enumerate(permutations(responses)):
                with self.subTest(order=order, expected=expected):
                    service = self.service(*(data for region in order for data in responses[region]),
                                           name=f"{expected}{index}")
                    row = self.row(service, order)
                    self.assertEqual(service.provider.attempts, 6)
                    self.assertFalse(row["is_free"])
                    statuses = row["storefront_status"]
                    self.assertEqual(statuses["us"]["game"]["availability"], expected)
                    self.assertEqual(statuses["de"]["game"]["reason"], "temporary_failure")
                    self.assertEqual(statuses["de"]["offer"]["availability"], "available")
                    self.assertEqual(statuses["pl"]["game"]["pricing"], "free_listing")
                    self.assertEqual(RetainedRows.pack([row])[0]["storefront_status"], statuses)
                    if previous is not None:
                        self.assertEqual(previous, statuses)
                    previous = statuses

    def test_release_and_visibility_are_independent_of_pricing(self):
        cases = [(72850, 8999, "unlisted"), (1293830, None, "unlisted"),
                 (1422450, None, "is_coming_soon"), (2769570, 29900, "is_coming_soon"),
                 (4245560, 21899, "is_coming_soon"), (4260840, 29900, "is_coming_soon")]
        for app, amount, flag in cases:
            with self.subTest(app=app):
                fields = {flag: True, "visible": False}
                if amount:
                    fields["best_purchase_option"] = package(original_price_in_cents=str(amount),
                                                             final_price_in_cents=str(amount))
                service = self.service({str(app): quote(amount) if amount else EMPTY}, browse(item(app, **fields)),
                                       {str(app): quote(currency="USD") if amount else FAILED}, browse(item(app, **fields)))
                row = self.row(service, app=str(app))
                status = row["storefront_status"]["pl"]
                self.assertTrue(status["unlisted" if flag == "unlisted" else "coming_soon"])
                for route in ("game", "offer"):
                    self.assertEqual(status[route]["availability"], "available" if amount else "unknown")
                if amount:
                    self.assertEqual(row["default_prices"]["pl"]["amount"], amount / 100)
                else:
                    self.assertNotIn("pl", row["default_prices"])
                    self.assertEqual(row["storefront_status"]["us"]["game"]["reason"], "lookup_unsuccessful")

    def test_free_with_parent_and_paid_extra_is_not_a_required_purchase(self):
        # Synthetic parent fields model a known base game. No ownership assumptions.
        game = item(2477290, is_free=True, related_items={"parent_appid": 220, "dlc_parent_appids": [220]},
                    best_purchase_option=package(final_price_in_cents="900"))
        service = self.service(*[{"2477290": EMPTY}, browse(game)] * 2)
        row = self.row(service, app="2477290", offer_basis="best")
        self.assertTrue(row["is_free"])
        self.assertIsNone(row["best_offer_comparison"])
        state = row["storefront_status"]["pl"]
        self.assertEqual(state["game"]["condition"], "known_prerequisite")
        self.assertEqual(state["game"]["prerequisite_app_ids"], [220])
        self.assertEqual(state["game"]["pricing"], "free_listing")
        self.assertEqual(state["offer"]["pricing"], "priced")
        warm = self.row(self.service(), (US, PL), app="2477290", order="price")
        self.assertEqual(warm["storefront_status"], row["storefront_status"])

    def test_zero_sale_and_unexplained_zero_are_numeric_prices(self):
        sale = quote(discount=100)
        sale["data"]["price_overview"]["final"] = 0
        row = self.row(self.service({"1": sale}, browse(item(is_free=True, best_purchase_option=package())),
                                     {"1": quote(0, "USD")}, browse(item())))
        self.assertFalse(row["is_free"])
        for country, promotion in (("pl", "sale"), ("us", "none_reported")):
            state = row["storefront_status"][country]["game"]
            self.assertEqual((state["pricing"], state["promotion"]), ("priced", promotion))
            self.assertEqual(row["default_prices"][country]["amount"], 0)

    def test_claim_preserves_paid_reference_with_or_without_deadline(self):
        def claim(end):
            return browse(item(is_free=True, is_free_temporarily=True,
                               best_purchase_option=package(is_free_to_keep=True, free_to_keep_ends=end)))
        row = self.row(self.service({"1": quote(discount=100)}, claim(NOW + 60),
                                    {"1": EMPTY}, claim(None)))
        statuses = row["storefront_status"]
        self.assertFalse(row["is_free"])
        self.assertEqual(statuses["pl"]["game"]["pricing"], "priced")
        self.assertEqual(statuses["pl"]["offer"]["promotion"], "free_to_keep")
        self.assertEqual(row["default_prices"]["pl"]["base_amount"], 12)
        self.assertEqual(statuses["us"]["offer"]["promotion"], "free_to_keep")
        self.assertNotIn("us", row["claim_deadlines"])
        self.assertEqual(row["default_prices"]["us"]["amount"], 0)
        self.assertEqual(statuses["us"]["game"]["pricing"], "priced")
        expired = expire_promotions(row, NOW + 60)["storefront_status"]
        self.assertEqual(expired["pl"]["offer"]["promotion"], "unknown")
        self.assertEqual(expired["pl"]["game"]["pricing"], "missing")
        self.assertEqual(statuses["pl"]["offer"]["promotion"], "free_to_keep")

    def test_zero_package_discount_with_no_default_cannot_hide_a_title_as_normally_free(self):
        row = self.row(self.service({"1": EMPTY}, browse(item(is_free=True, best_purchase_option=package())),
                                    {"1": EMPTY}, browse(item(is_free=True))))
        self.assertFalse(row["is_free"])
        status = row["storefront_status"]["pl"]
        self.assertEqual(status["game"]["pricing"], "missing")
        self.assertEqual(status["offer"]["promotion"], "sale")

    def test_trial_and_sale_can_coexist_without_free_purchase(self):
        sale = quote(discount=50)
        sale["data"]["price_overview"]["final"] = 600
        trial = {"start_time": NOW, "end_time": NOW + 60, "appid": 1}
        row = self.row(self.service({"1": sale}, browse(item(is_free=True, free_weekend=trial)),
                                    {"1": EMPTY}, browse(item(is_free=True, free_weekend={**trial, "appid": 2}))))
        self.assertFalse(row["is_free"])
        statuses = row["storefront_status"]
        self.assertEqual(statuses["pl"]["play_access"], "temporary_play")
        self.assertEqual(statuses["pl"]["game"]["promotion"], "sale")
        self.assertEqual(statuses["us"]["play_access"], "unknown")
        self.assertEqual(statuses["us"]["game"]["pricing"], "missing")

        with patch("steam_price_polisher.jobs.time.time") as clock:
            clock.return_value = NOW
            job = Job("example", ComparisonConfig(PL, (US,)), "owner", "priority")
            job.append(row)
            job.update(state="complete")
            clock.return_value = NOW + 60
            current = job.snapshot()["items"][0]
            self.assertEqual(current["storefront_status"]["pl"]["play_access"], "unknown")
            self.assertEqual(current["default_prices"]["pl"]["amount"], 6)
            self.assertNotIn("recheck_regions", current)

    def test_independent_paid_extra_expiring_cannot_erase_a_free_listing(self):
        extra = package(final_price_in_cents="900", active_discounts=[{"discount_end_date": NOW + 1}])
        row = self.row(self.service({"1": EMPTY}, browse(item(is_free=True, best_purchase_option=extra)),
                                    {"1": quote(currency="USD")}, browse(item())))
        expired = expire_promotions(row, NOW + 1)
        self.assertNotIn("recheck_regions", expired)
        self.assertEqual(expired["storefront_status"]["pl"]["game"]["pricing"], "free_listing")
        self.assertEqual(expired["storefront_status"]["pl"]["offer"]["reason"], "expired")

    def test_offer_condition_does_not_change_game_or_establish_account_eligibility(self):
        row = self.row(self.service({"1": EMPTY}, browse(item(related_items={"parent_appid": 9},
                                        best_purchase_option=package(free_with_master_sub_appid=220))),
                                    {"1": EMPTY}, browse(item(best_purchase_option=package(
                                        packageid=0, bundleid=5, must_purchase_as_set=True)))))
        statuses = row["storefront_status"]
        self.assertEqual(statuses["pl"]["game"]["condition"], "unresolved")
        self.assertEqual(statuses["pl"]["game"]["prerequisite_app_ids"], [])
        self.assertEqual(statuses["pl"]["offer"]["prerequisite_app_ids"], [220])
        self.assertEqual(statuses["pl"]["offer"]["condition"], "known_prerequisite")
        self.assertEqual(statuses["us"]["offer"]["condition"], "unresolved")
        self.assertEqual(statuses["us"]["game"]["condition"], "none_reported")
        self.assertFalse(row["is_free"])

    def test_conflict_and_mismatch_preserve_evidence_without_claiming_availability(self):
        row = self.row(self.service({"1": quote()}, browse(item(success=15, unvailable_for_country_restriction=True)),
                                    {"1": quote()}, browse(item(best_purchase_option=package()))))
        statuses = row["storefront_status"]
        self.assertEqual(statuses["pl"]["game"]["availability"], "unknown")
        self.assertEqual(statuses["pl"]["game"]["reason"], "conflicting_listing")
        self.assertEqual(statuses["pl"]["game"]["pricing"], "priced")
        self.assertEqual(statuses["us"]["game"]["reason"], "region_mismatch")
        self.assertEqual(statuses["us"]["game"]["pricing"], "missing")
        self.assertEqual(statuses["us"]["offer"]["availability"], "unknown")

    def test_stale_price_and_lapsed_listing_do_not_confirm_current_availability(self):
        self.row(self.service({"1": quote()}, browse(item()), {"1": EMPTY}, browse(item(is_free=True))))
        self.now += 21600
        row = self.row(self.service(timeout(), timeout(), timeout(), timeout()))
        self.assertFalse(row["is_free"])
        statuses = row["storefront_status"]
        self.assertEqual(statuses["us"]["game"]["pricing"], "missing")
        self.assertEqual(statuses["pl"]["game"]["availability"], "unknown")
        self.assertEqual(statuses["pl"]["game"]["pricing"], "priced")
        self.assertEqual(row["default_prices"]["pl"]["source"], "stale cache")
