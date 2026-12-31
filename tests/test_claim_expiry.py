"""Regional observations across jobs, cache refreshes and retained HTTP snapshots."""

import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch

from steam_price_polisher.analysis import AnalysisRunner
from steam_price_polisher.batching import CachedBatchPriceService, SteamBatchProvider
from steam_price_polisher.cache import SQLiteCache
from steam_price_polisher.configuration import ComparisonConfig, RegionConfig
from steam_price_polisher.http_client import HttpClientError, JsonHttpClient
from steam_price_polisher.job_polling import poll_job
from steam_price_polisher.jobs import Job
from steam_price_polisher.models import SkipCategory, WishlistItem
from steam_price_polisher.results import comparison_row
from steam_price_polisher.steam_access import SteamAccessError
from tests.test_storefront_evidence import PL, US, browse, item, package, quote


END = 100_000


def giveaway(end=END):
    return browse(item(is_free=True, is_free_temporarily=True, visible=True,
                       related_items={"parent_appid": 20, "dlc_parent_appids": [20]},
                       best_purchase_option=package(is_free_to_keep=True, free_to_keep_ends=end,
                                                    free_to_keep_base_package=12, discount_pct=0)))


class ClaimExpiryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "cache.sqlite3"
        self.now = END - 60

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

    def test_polish_giveaways_use_zero_for_both_bases_and_loading_orders(self):
        cases = [(4680240, 2549, 1946142, 1629116, 0), (222621, 2299, 1998885, 55820, 100)]
        prices = {"1": quote(100)}
        offers = [item()]
        for app, cents, package_id, original, percent in cases:
            prices[str(app)] = quote(cents, discount=100)
            offers.append(item(app, visible=True, is_free=True, is_free_temporarily=True,
                               best_purchase_option=package(packageid=package_id, discount_pct=percent,
                                   original_price_in_cents=str(cents), is_free_to_keep=True,
                                   free_to_keep_ends=END, free_to_keep_base_package=original)))
        foreign = {app: quote(1000, "USD") for app in prices}
        service = self.service(prices, browse(*offers), foreign, browse(*(item(int(app)) for app in prices)))
        for order in ("price", "discount"):
            for basis in ("game", "best"):
                runner = AnalysisRunner(service, home=PL, alternatives=(US,))
                rows = list(runner.run([WishlistItem(app) for app in prices], {"USD": 4},
                                       order=order, offer_basis=basis))
                self.assertEqual([row.app_id for row in rows], ["4680240", "222621", "1"])
                for row, (app, cents, package_id, original, percent) in zip(rows, cases):
                    self.assertTrue(row.comparison.is_fair)
                    self.assertEqual(row.comparison.home_price.amount, 0)
                    self.assertEqual(row.comparison.savings, 40)
                    self.assertEqual(row.default_prices["pl"]["base_amount"], cents / 100)
                    self.assertEqual(row.default_prices["pl"]["discount_percent"], 100)
                    self.assertEqual(row.storefront_status["pl"]["game"]["promotion"], "free_to_keep")
                    self.assertFalse(row.is_free)
                    self.assertEqual(row.best_offers["pl"]["id"], package_id)
                    self.assertEqual(row.storefront_evidence["pl"].offer.value.discount.reported, percent)
                    self.assertEqual(service.cache.get_price(str(app), "pl", "PLN").result.price.amount, cents / 100)
                self.assertEqual(service.provider.attempts, 4 if order == "price" and basis == "game" else 0)
                service = self.service()

    def test_unreliable_regular_reference_does_not_invent_savings(self):
        service = self.prepare({"1": quote(1300)}, giveaway())
        price = service.get_regional_price("1", "pl", "PLN").result.price
        self.assertEqual(price.amount, 0)
        self.assertIsNone(price.base_amount)
        self.assertIsNone(price.discount_percent)

    def test_restricted_and_stale_claims_are_excluded_from_both_modes(self):
        blocked = giveaway()
        blocked["response"]["store_items"][0]["unvailable_for_country_restriction"] = True
        service = self.prepare({"1": quote()}, blocked)
        self.assertEqual(service.get_regional_price("1", "pl", "PLN").result.price.amount, 12)
        self.assertNotIn("price", service.best_offers("1", [PL])["pl"])
        self.now += 61
        self.prepare({"1": quote(discount=100)}, giveaway(END + 3600))
        self.now += 301
        timeout = HttpClientError("Timeout", transient=True)
        failed = self.prepare(timeout, timeout)
        self.assertEqual(failed.get_regional_price("1", "pl", "PLN").result.price.amount, 12)
        self.assertNotIn("price", failed.best_offers("1", [PL])["pl"])

    def test_reopen_preserves_evidence_and_caps_all_three_observations(self):
        first = self.prepare({"1": quote(discount=100)}, giveaway()).storefront_evidence("1", "pl")
        self.now = END - 1
        warm = self.prepare()
        record = warm.get_regional_price("1", "pl", "PLN").evidence
        for field in ("quote", "listing", "offer"):
            original, cached = getattr(first, field), getattr(record, field)
            self.assertEqual(cached.value, original.value)
            self.assertEqual(cached.origin, "cache")
            self.assertEqual(cached.observed_at, END - 60)
            self.assertEqual(cached.valid_until, END)
        self.assertEqual(warm.best_offers("1", [PL])["pl"]["price"]["amount"], 0)
        self.now = END
        with self.assertRaises(SteamAccessError) as error:
            warm.get_regional_price("1", "pl", "PLN")
        self.assertEqual(error.exception.category, SkipCategory.RECHECK_REQUIRED)
        self.assertEqual(warm.best_offers("1", [PL])["pl"], {"status": "expired"})
        self.assertEqual(warm.provider.attempts, 0)

    def test_expired_fallback_is_blocked_then_a_fresh_paid_quote_can_stand_alone(self):
        self.prepare({"1": quote(discount=100)}, giveaway())
        self.now = END
        timeout = HttpClientError("Timeout", transient=True)
        failed = self.prepare(timeout, timeout)
        with self.assertRaises(SteamAccessError):
            failed.get_regional_price("1", "pl", "PLN")
        self.assertNotIn("price", failed.best_offers("1", [PL])["pl"])
        facts = failed.storefront_evidence("1", "pl")
        self.assertEqual(facts.claim_deadline, END)
        for observation in (facts.quote, facts.offer, facts.listing):
            self.assertEqual(observation.observed_at, END - 60)
            self.assertEqual(observation.failed_at, END)
            self.assertTrue(observation.retryable)
        self.now += 1
        retry = self.prepare({"1": quote(900)}, timeout)
        result = retry.get_regional_price("1", "pl", "PLN")
        self.assertEqual(result.result.price.amount, 9)
        self.assertIsNone(result.evidence.claim_deadline)
        self.assertNotIn("price", retry.best_offers("1", [PL])["pl"])
        self.assertEqual(self.prepare(browse(item())).get_regional_price("1", "pl", "PLN").source, "cache")

    def test_offer_refresh_cannot_renew_or_uncap_an_older_quote(self):
        self.now = END - 2000
        self.prepare({"1": quote()}, browse(item()))
        self.now += 901
        current = self.prepare(giveaway()).storefront_evidence("1", "pl")
        self.assertEqual(current.quote.observed_at, END - 2000)
        self.assertEqual(current.offer.observed_at, self.now)
        self.now += 901
        # The newly discovered promotion shortens the old quote's refresh time.
        self.assertEqual(current.quote.valid_until, current.quote.observed_at + 900)
        timeout = HttpClientError("Timeout", transient=True)
        replaced = self.prepare(timeout, browse(item())).storefront_evidence("1", "pl")
        self.assertEqual(replaced.quote.observed_at, current.quote.observed_at)
        self.assertEqual(replaced.quote.claim_ends, END)
        self.assertEqual(replaced.quote.stale_until, END)
        self.assertIsNone(replaced.offer.claim_ends)
        self.now = END
        service = self.prepare({"1": quote(1100)})
        self.assertEqual(service.get_regional_price("1", "pl", "PLN").result.price.amount, 11)

    def test_denial_preserves_earlier_credits_without_carrying_free_status_forward(self):
        self.prepare({"1": {"success": True, "data": []}}, browse(item(
            name="Known", is_free=True, basic_info={"developers": [{"name": "Studio"}]})))
        self.now += 901
        self.prepare(browse(item(success=15, visible=False)))
        warm = self.prepare()
        lookup = warm.get_regional_price("1", "pl", "PLN")
        self.assertEqual(lookup.result.developers, ("Studio",))
        self.assertIsNone(lookup.result.is_free)
        self.assertEqual(lookup.evidence.listing.value.result_code, 15)
        self.assertEqual(warm.metadata["1", "pl"]["credits_observed_at"], END - 60)

    def test_rejected_currency_is_separate_from_last_usable_quote(self):
        self.prepare({"1": quote()}, browse(item()))
        self.now += 3601
        failed = self.prepare({"1": quote(300, "USD")}, browse(item()))
        facts = failed.storefront_evidence("1", "pl")
        self.assertEqual(facts.quote.failure, SkipCategory.REGION_MISMATCH)
        self.assertEqual(facts.quote.value.currency, "USD")
        self.assertEqual(facts.previous_quote.value.currency, "PLN")
        self.assertEqual(facts.previous_quote.observed_at, END - 60)
        self.assertEqual(failed.cache.get_price("1", "pl", "PLN").result.price.amount, 12)

    def test_deadline_precedes_long_price_prefetch_and_works_with_browse_first(self):
        service = self.service(giveaway(), {"1": quote(discount=100)})
        list(service.prepare_metadata(["1"], PL))
        list(service.prepare_baseline(["1"], PL))
        self.assertEqual(service.cache.get_price("1", "pl", "PLN").claim_ends, END)
        self.now = END
        service.prepare(["1"], [PL])
        self.assertEqual(service.provider.attempts, 2)
        with self.assertRaises(SteamAccessError):
            service.get_regional_price("1", "pl", "PLN")
        self.assertEqual(service.best_offers("1", [PL])["pl"]["status"], "expired")

    def test_denial_and_explicit_restriction_survive_cancellation_and_retry(self):
        stores = [RegionConfig("de", "EUR"), PL, US]
        first = self.service({"1": {"success": True, "data": []}}, browse(item(is_free=True)),
                             {"1": {"success": False}}, browse(item(success=15, visible=False,
                                                                   unvailable_for_country_restriction=True)))
        def cancel():
            if first.provider.attempts == 4 and first.offers.get(("1", "pl")):
                raise RuntimeError("cancelled")
        first.provider.check = cancel
        with self.assertRaisesRegex(RuntimeError, "cancelled"):
            first.prepare(["1"], stores)
        retry = self.service({"1": {"success": False}}, browse(item(success=15)))
        retry.prepare(["1"], list(reversed(stores)))
        self.assertEqual(retry.provider.attempts, 2)
        warm = self.service()
        warm.prepare(["1"], stores)
        self.assertEqual(warm.provider.attempts, 0)
        self.assertTrue(warm.storefront_evidence("1", "de").listing.value.is_free)
        restricted = warm.storefront_evidence("1", "pl").listing
        denied = warm.storefront_evidence("1", "us").listing
        self.assertIs(restricted.value.country_restricted, True)
        self.assertIsNone(denied.value.country_restricted)
        self.assertEqual((restricted.failure, denied.failure), ("access_denied", "access_denied"))

    def test_schema_nine_upgrade_keeps_legacy_quote_without_guessing_raw_fields(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.executescript("""
                CREATE TABLE regional_prices (app_id TEXT, region TEXT, currency TEXT, amount REAL,
                    game_name TEXT, status TEXT, detail TEXT, fetched_at REAL, base_amount REAL,
                    discount_percent INTEGER, PRIMARY KEY (app_id,region));
                INSERT INTO regional_prices VALUES ('1','pl','PLN',12,'Example','available',NULL,99900,12,0);
                CREATE TABLE batch_observations (kind TEXT, app_id TEXT, region TEXT, payload TEXT,
                    fetched_at REAL, PRIMARY KEY(kind, app_id, region));
                INSERT INTO batch_observations VALUES ('metadata','1','pl','{"unavailable":true}',99900);
                INSERT INTO batch_observations VALUES ('offer','1','pl','{"status":"unavailable","currency":"PLN"}',99900);
                PRAGMA user_version=9;
            """)
        lookup = self.prepare().get_regional_price("1", "pl", "PLN")
        self.assertEqual(lookup.result.price.amount, 12)
        self.assertIsNone(lookup.evidence.quote.value)
        self.assertIsNone(lookup.evidence.listing.value)
        self.assertIsNone(lookup.evidence.offer.value)
        self.assertIsNone(lookup.evidence.claim_deadline)

    def test_deadline_invalidates_poll_prefix_and_retained_validator_without_extending_job(self):
        service = self.service({"1": quote(discount=100)}, giveaway(),
                               {"1": quote(300, "USD")}, browse(item()))
        progress = next(AnalysisRunner(service, home=PL, alternatives=(US,)).run([WishlistItem("1")], {"USD": 4}))
        row = comparison_row(progress, manually_added=False, creator_ids=None)
        self.assertEqual(row["claim_deadlines"], {"pl": END})
        for retained in (True, False):
            with self.subTest(retained=retained), patch("steam_price_polisher.jobs.time.time") as clock:
                clock.return_value = END - 1
                job = Job("example", ComparisonConfig(PL, (US,)), "owner", "priority")
                job.append(row)
                if retained:
                    job.update(state="complete")
                updated = job.updated
                tag, _ = poll_job(job, cursor="start")
                cursor = f"{job.id}:0:1"
                self.assertIsNone(poll_job(job, tag, cursor)[1])
                clock.return_value = END
                new_tag, response = poll_job(job, tag, cursor)
                self.assertNotEqual(tag, new_tag)
                data = json.loads(response) if retained else response
                self.assertEqual(data["row_cursor"]["offset"], 0)
                expired = data["items"][0]
                self.assertEqual(expired["recheck_regions"], ["pl"])
                self.assertIsNone(expired["comparison"])
                self.assertEqual(expired["best_offers"]["pl"]["status"], "expired")
                self.assertNotIn("pl", expired["default_prices"])
                self.assertEqual(expired["default_prices"]["us"]["amount_in_home"], 12)
                self.assertEqual(expired["storefront_evidence"]["pl"]["quote"]["observed_at"], END - 60)
                self.assertEqual(job.updated, updated)
                self.assertIsNone(poll_job(job, new_tag, f"{job.id}:1:1")[1])
                self.assertEqual(job.snapshot()["items"][0]["recheck_regions"], ["pl"])
                self.assertIsNotNone(row["comparison"])
