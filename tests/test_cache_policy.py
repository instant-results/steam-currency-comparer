"""Offline clock and reopen tests for regional cache policy."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from steam_price_polisher.analysis import AnalysisRunner
from steam_price_polisher.batching import CachedBatchPriceService, SteamBatchProvider, parse_browse
from steam_price_polisher.cache import SQLiteCache
from steam_price_polisher.configuration import ComparisonConfig
from steam_price_polisher.http_client import HttpClientError, JsonHttpClient
from steam_price_polisher.jobs import Job
from steam_price_polisher.models import WishlistItem
from steam_price_polisher.price_service import CachedPriceService
from steam_price_polisher.results import comparison_row
from steam_price_polisher.steam_access import SteamAccessError, SteamTemporaryError
from tests.test_storefront_evidence import PL, US, browse, item, package, quote


START = 1_000_000
END = START + 60


def timeout():
    return HttpClientError("Timeout", transient=True)


def discounted():
    data = quote(discount=50)
    data["data"]["price_overview"]["final"] = 600
    return data


def sale(**changes):
    option = package(final_price_in_cents="600", discount_pct=50,
                     active_discounts=[{"discount_end_date": END + 900}, {"discount_end_date": END}])
    return browse(item(best_purchase_option={**option, **changes}))


class CachePolicyTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "cache.db"
        self.now = START

    def service(self, *responses):
        http = Mock(spec=JsonHttpClient)
        http.get_json.side_effect = responses
        cache = SQLiteCache(self.path, clock=lambda: self.now)
        return CachedBatchPriceService(SteamBatchProvider(http), cache, clock=lambda: self.now)

    def prepare(self, *responses):
        service = self.service(*responses)
        service.prepare(["1"], [PL])
        self.assertEqual(service.provider.attempts, len(responses))
        return service

    def test_negative_prices_and_denial_variants_are_independent(self):
        service = self.service({"1": {"success": False}, "2": {"success": True, "data": []}},
                               browse(item(success=15), item(2, success=15, unvailable_for_country_restriction=True)))
        service.prepare(["1", "2"], [PL])
        for app_id, duration in (("1", 1800), ("2", 21600)):
            record = service.storefront_evidence(app_id, "pl")
            self.assertEqual(record.quote.valid_until, START + 1800)
            self.assertEqual(record.quote.stale_until, START + 3600)
            self.assertEqual(record.listing.valid_until, START + duration)
        self.now += 1800
        self.assertEqual(self.prepare({"1": quote()}, browse(item())).get_regional_price("1", "pl", "PLN").source, "live")

    def test_weekend_has_two_hour_limit_and_independent_start_and_end(self):
        def trial(start, end):
            return browse(item(is_free=True, is_free_temporarily=True,
                               free_weekend={"appid": 1, "start_time": start, "end_time": end}))

        upcoming = self.prepare({"1": quote()}, trial(END, END + 60)).storefront_evidence("1", "pl")
        self.assertEqual(upcoming.listing.valid_until, END)
        self.assertEqual(upcoming.quote.valid_until, START + 3600)
        self.now = END
        active = self.prepare(trial(END, END + 60))
        facts = active.storefront_evidence("1", "pl")
        self.assertEqual(facts.listing.event_at, END + 60)
        self.assertEqual(facts.listing.stale_until, END + 60)
        self.assertFalse(active.get_regional_price("1", "pl", "PLN").result.is_free)
        self.now += 60
        after = self.prepare(timeout())
        self.assertFalse(after.storefront_evidence("1", "pl").listing.can_fallback(self.now))
        self.assertEqual(after.get_regional_price("1", "pl", "PLN").source, "cache")
        long = self.prepare(trial(END, END + 100000)).storefront_evidence("1", "pl")
        self.assertEqual(long.listing.valid_until, self.now + 7200)
        self.assertTrue(long.listing.can_fallback(self.now + 7199))
        self.assertFalse(long.listing.can_fallback(self.now + 7200))
        self.assertEqual(long.listing.stale_until, long.listing.valid_until)
        self.assertEqual(long.offer.valid_until, self.now + 900)
        self.now += 900
        failed = self.prepare(timeout()).storefront_evidence("1", "pl")
        self.assertTrue(failed.listing.can_fallback(self.now))
        self.assertEqual(failed.listing.observed_at, END + 60)

    def test_sale_end_survives_reopen_and_blocks_stale_price_and_offer(self):
        self.prepare({"1": discounted()}, sale())
        self.now = END - 1
        warm = self.prepare()
        facts = warm.storefront_evidence("1", "pl")
        self.assertEqual(facts.quote.event_at, END)
        self.assertEqual(facts.offer.value.discount_ends, END)
        self.assertEqual(facts.quote.stale_until, END)
        self.assertIsNone(facts.claim_deadline)
        self.now = END
        with self.assertRaises(SteamAccessError):
            warm.get_regional_price("1", "pl", "PLN")
        self.assertEqual(warm.best_offers("1", [PL])["pl"]["status"], "expired")
        failed = self.prepare(timeout(), timeout())
        with self.assertRaises(SteamAccessError):
            failed.get_regional_price("1", "pl", "PLN")
        retry = self.prepare({"1": discounted()}, timeout())
        self.assertEqual(retry.get_regional_price("1", "pl", "PLN").source, "live")
        self.assertIsNone(retry.storefront_evidence("1", "pl").quote.event_at)

    def test_an_already_ended_live_discount_cannot_revive_a_matching_quote(self):
        self.now = END
        service = self.prepare({"1": discounted()}, sale())
        with self.assertRaises(SteamAccessError):
            service.get_regional_price("1", "pl", "PLN")

    def test_unreliable_discount_dates_do_not_limit_reuse(self):
        for entries in ([], [None], [{}], [{"discount_end_date": True}], [{"discount_end_date": 0}],
                        [{"discount_end_date": END}, {}], [{"discount_end_date": END, "master_sub_appid": 2}]):
            with self.subTest(entries=entries):
                evidence = parse_browse(sale(active_discounts=entries), ["1"], "pl", "PLN")["1"]["offer_evidence"]
                self.assertIsNone(evidence.discount_ends)

    def test_only_matching_package_expires_the_default_in_retained_results(self):
        cases = [({}, True), ({"packageid": 0, "bundleid": 10}, False),
                 ({"final_price_in_cents": "300", "discount_pct": 75}, False)]
        for index, (changes, matched) in enumerate(cases):
            with self.subTest(changes=changes), patch("steam_price_polisher.jobs.time.time") as clock:
                self.path = self.path.with_name(f"case-{index}.db")
                service = self.service({"1": discounted()}, sale(**changes),
                                       {"1": quote(300, "USD")}, browse(item()))
                progress = next(AnalysisRunner(service, home=PL, alternatives=(US,)).run([WishlistItem("1")], {"USD": 4}))
                row = comparison_row(progress, manually_added=False, creator_ids=None)
                self.assertEqual(row["offer_deadlines"], {"pl": END})
                self.assertEqual(row["price_deadlines"], {"pl": END} if matched else None)
                clock.return_value = END - 1
                job = Job("example", ComparisonConfig(PL, (US,)), "owner", "priority")
                job.append(row)
                job.update(state="complete")
                revision = job.revision
                clock.return_value = END
                expired = job.snapshot()["items"][0]
                self.assertGreater(job.revision, revision)
                self.assertEqual(expired["best_offers"]["pl"]["status"], "expired")
                self.assertEqual("pl" in expired["default_prices"], not matched)
                self.assertIn("us", expired["default_prices"])
                self.assertEqual(expired["comparison"] is None, matched)
                self.assertIsNotNone(row["comparison"])

    def test_conflicting_giveaway_amounts_have_the_same_lifetime_after_reopen(self):
        offer = package(is_free_to_keep=True, free_to_keep_ends=START + 7200, discount_pct=0)
        first = self.prepare({"1": quote(discount=100)}, browse(item(best_purchase_option=offer)))
        for service in (first, self.prepare()):
            facts = service.storefront_evidence("1", "pl")
            self.assertEqual(facts.quote.valid_until, START + 300)
            self.assertEqual(facts.offer.valid_until, START + 300)
            self.assertEqual(facts.claim_deadline, START + 7200)
            self.assertEqual(facts.quote.stale_until, START + 3600)

    def test_stale_sale_crossing_maximum_age_while_waiting_does_not_report_offer_expiry(self):
        self.prepare({"1": discounted()}, browse(item()))
        self.now += 3599
        service = self.prepare(timeout(), timeout())
        self.assertEqual(service.get_regional_price("1", "pl", "PLN").source, "stale cache")
        self.now += 1
        with self.assertRaises(SteamTemporaryError):
            service.get_regional_price("1", "pl", "PLN")

    def test_conflict_shortens_both_sources_and_rechecks_after_five_minutes(self):
        service = self.prepare({"1": quote()}, browse(item(success=15, unvailable_for_country_restriction=True)))
        facts = service.storefront_evidence("1", "pl")
        self.assertEqual(facts.listing.valid_until, START + 300)
        self.assertEqual(facts.quote.valid_until, START + 300)
        self.now += 299
        self.prepare()
        self.now += 1
        resolved = self.prepare({"1": quote()}, browse(item())).storefront_evidence("1", "pl")
        self.assertEqual(resolved.quote.valid_until, self.now + 3600)
        self.assertEqual(self.prepare().storefront_evidence("1", "pl").quote.valid_until, self.now + 3600)

    def test_later_free_listing_shortens_existing_paid_quote_without_redating_it(self):
        self.prepare({"1": quote()}, browse(item()))
        self.now += 900
        facts = self.prepare(browse(item(is_free=True))).storefront_evidence("1", "pl")
        self.assertEqual(facts.quote.valid_until, START + 300)
        self.assertEqual(facts.quote.observed_at, START)
        self.assertTrue(self.service().cache.get_price("1", "pl", "PLN").conflict)
        self.prepare({"1": {"success": True, "data": []}})

    def test_stale_age_limits_are_measured_from_retrieval_and_separate_from_credits(self):
        self.prepare({"1": quote()}, browse(item(best_purchase_option=package(final_price_in_cents="600"))))
        self.now += 3600
        first = self.prepare(timeout(), timeout())
        self.assertEqual(first.get_regional_price("1", "pl", "PLN").source, "stale cache")
        self.assertNotIn("price", first.best_offers("1", [PL])["pl"])
        self.now = START + 86400
        failed = self.prepare(timeout(), timeout())
        with self.assertRaises(SteamAccessError):
            failed.get_regional_price("1", "pl", "PLN")
        self.assertEqual(failed.metadata["1", "pl"]["source"], "cache")
        self.now = START + 7 * 86400
        self.assertEqual(self.prepare(timeout(), timeout()).metadata["1", "pl"]["source"], "stale cache")
        self.now = START + 30 * 86400
        self.assertNotIn(("1", "pl"), self.prepare(timeout(), timeout()).metadata)

    def test_cli_matches_hour_boundary_and_refuses_excessive_stale_age(self):
        cache = self.prepare({"1": quote()}, browse(item())).cache
        provider = Mock()
        provider.get_regional_price.side_effect = SteamTemporaryError("Timeout", app_id="1", region="pl")
        cli = CachedPriceService(provider, cache, clock=lambda: self.now)
        self.now += 3599
        self.assertEqual(cli.get_regional_price("1", "pl", "PLN").source, "cache")
        provider.get_regional_price.assert_not_called()
        self.now += 1
        self.assertEqual(cli.get_regional_price("1", "pl", "PLN").source, "stale cache")
        self.now = START + 86400
        with self.assertRaises(SteamTemporaryError):
            cli.get_regional_price("1", "pl", "PLN")
