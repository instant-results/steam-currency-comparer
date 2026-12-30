"""Selection and result contracts at the comparison runner boundary."""

import json
import tempfile
import unittest
from unittest.mock import patch

from steam_price_polisher.analysis import AnalysisProgress
from steam_price_polisher.configuration import ComparisonConfig
from steam_price_polisher.jobs import JobManager
from steam_price_polisher.models import ExchangeRate, SkipCategory, SkippedGame, WishlistItem, WishlistResult


class JobRunnerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.manager = JobManager(directory.name, start_worker=False)
        self.steam = self.enterContext(patch("steam_price_polisher.job_runner.SteamClient")).return_value
        rates = self.enterContext(patch("steam_price_polisher.job_runner.CachedExchangeRateProvider"))
        rates.return_value.get_rate_details.return_value = {
            "PLN": ExchangeRate("PLN", 1, "2026-10-19"), "USD": ExchangeRate("USD", 4, "2026-10-19"),
        }
        self.run_analysis = self.enterContext(patch("steam_price_polisher.job_runner.AnalysisRunner")).return_value.steps
        self.config = ComparisonConfig.from_regions(["us"])

    def test_discovery_merges_manual_additions_before_applying_exclusions(self):
        original = WishlistItem("20", "Original title", priority=1)
        self.steam.get_wishlist.return_value = WishlistResult((original, WishlistItem("10")), "mock")
        job = self.manager.submit("76561198000000000", self.config, "owner",
                                  added_app_ids=("20", "30", "40"), excluded_app_ids=("10", "40"))
        self.run_analysis.return_value = ()
        self.manager.execute(job)
        self.assertEqual(job.snapshot()["state"], "complete")
        self.assertEqual(self.run_analysis.call_args.args[0], (original, WishlistItem("30")))
        self.assertEqual(job.snapshot()["total"], 2)

    def test_result_rows_keep_manual_origin_and_replace_raw_skip_details(self):
        for category, expected in ((SkipCategory.APP_UNAVAILABLE, "complete"),
                                   (SkipCategory.TEMPORARY_FAILURE, "partial")):
            with self.subTest(category=category):
                job = self.manager.submit("selection", self.config, "owner", app_ids=("10",), added_app_ids=("10",))
                skipped = SkippedGame("10", "Title", "private upstream detail", category)
                self.run_analysis.return_value = (AnalysisProgress(
                    1, 1, "10", "Title", None, skipped, cache_hits=1, stale_cache_hits=0, live_requests=2,
                ),)
                self.manager.execute(job)
                result = job.snapshot()
                self.assertEqual(result["state"], expected)
                row, = result["items"]
                self.assertTrue(row["manually_added"])
                self.assertEqual(row["source_summary"], "cache 1, live 2")
                self.assertEqual(row["skipped"]["reason"], category.label)
                self.assertNotIn("private upstream detail", json.dumps(result))
        self.steam.get_wishlist.assert_not_called()
