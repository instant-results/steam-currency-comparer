"""Public fields produced without network, cache or job dependencies."""

import unittest
from dataclasses import asdict
from datetime import datetime, timedelta, timezone

from steam_price_polisher import results
from steam_price_polisher.analysis import AnalysisProgress
from steam_price_polisher.discovery import DiscoveryFailure, DiscoveryRequest
from steam_price_polisher.http_client import HttpClientError, NETWORK_ACCESS_MESSAGE
from steam_price_polisher.jobs import RetainedRows
from steam_price_polisher.models import (
    ConvertedPrice, ExchangeRate, GameComparison, PriceFields, PurchaseOffer,
    SkipCategory, SkippedGame, StorePrice,
)


class ResultTests(unittest.TestCase):
    def test_comparison_fields_survive_retention_with_and_without_catalogs(self):
        home = StorePrice("pl", "PLN", 20, 40, 50, "cache")
        alternative = ConvertedPrice("us", "USD", 6, 4, 24)
        comparison = GameComparison("10", "Game", home, (alternative,), True)
        progress = AnalysisProgress(
            1, 1, "10", "Game", comparison, None, 1, 0, 0,
            developers=("Studio",), publishers=(), best_offer_comparison=comparison,
        )
        for ids in (None, ["studio"]):
            with self.subTest(creator_ids=ids):
                row = results.comparison_row(progress, manually_added=False, creator_ids=ids)
                expected = results.ComparisonRow.__required_keys__
                if ids is not None:
                    expected = expected | {"creator_ids"}
                self.assertEqual(row.keys(), expected)
                self.assertEqual(row["comparison"], asdict(comparison))
                self.assertEqual(row["comparison"].keys(), results.ComparisonFields.__required_keys__)
                self.assertEqual(RetainedRows.pack([row])[0], row)

    def test_price_fields_match_the_dataclass_and_allow_older_offers(self):
        price = StorePrice("pl", "PLN", 10, 15, 33, "live", discount_calculated=True)
        self.assertEqual(price.to_fields(), asdict(price))
        self.assertEqual(PurchaseOffer.__required_keys__, {"status"})
        self.assertEqual(PriceFields.__optional_keys__, {"discount_calculated"})
        legacy = price.to_fields()
        del legacy["discount_calculated"]
        self.assertEqual(StorePrice(**legacy).amount, price.amount)

    def test_rate_rows_keep_precision_order_and_separate_check_and_retrieval_times(self):
        rates = [ExchangeRate("USD", 3.752, "2026-10-19"), ExchangeRate("PLN", 1, None)]
        checked = datetime(2026, 10, 20, 12, tzinfo=timezone(timedelta(hours=2)))
        usd, pln = results.rate_rows(rates, {"USD": 0}, checked)
        self.assertEqual(usd["rate_to_pln"], 3.752)
        self.assertEqual(usd["effective_date"], "2026-10-19")
        self.assertEqual(usd["checked_at_utc"], "2026-10-20T10:00:00+00:00")
        self.assertEqual(usd["retrieved_at_utc"], "1970-01-01T00:00:00+00:00")
        self.assertIsNone(pln["retrieved_at_utc"])

    def test_stale_rates_add_one_warning_after_catalog_warnings(self):
        rates = [ExchangeRate(key, 4, "2026-10-19", cache_status="stale cache") for key in ("USD", "EUR")]
        catalog, stale = results.rate_warnings(rates, ("Cached page",))
        self.assertEqual(catalog, "Cached page")
        self.assertIn("stale cached rates", stale)

    def test_only_technical_offer_failures_add_a_warning(self):
        rows = [{"best_offers": {"pl": {"status": "app_unavailable"}}}, {"best_offers": None}]
        self.assertIsNone(results.offer_warning(rows))
        rows.append({"best_offers": {"us": {"status": "invalid_response"}}})
        self.assertIn("Default game comparisons", results.offer_warning(rows))

    def test_catalog_row_copies_memberships_and_sanitizes_skipped_reason(self):
        skipped = SkippedGame("10", "Game", "private URL", SkipCategory.INVALID_RESPONSE)
        progress = AnalysisProgress(1, 1, "10", "Game", None, skipped, 0, 0, 1)
        memberships = ["studio"]
        row = results.comparison_row(progress, manually_added=False, creator_ids=memberships)
        memberships.clear()
        self.assertEqual(row["creator_ids"], ["studio"])
        self.assertEqual(row["skipped"].keys(), results.SkippedFields.__required_keys__)
        self.assertEqual(row["skipped"]["reason"], "Invalid Steam responses")
        self.assertEqual(skipped.reason, "private URL")
        self.assertNotIn("creator_ids", results.comparison_row(progress, manually_added=True, creator_ids=None))

    def test_unexpected_and_network_failures_hide_private_details(self):
        generic = results.worker_failure(RuntimeError("private path"))
        network = results.worker_failure(HttpClientError("private URL", network_access_denied=True))
        self.assertNotIn("private", str((generic, network)))
        self.assertNotIn("error_code", generic)
        self.assertEqual(network["error_code"], "network_access_denied")
        self.assertEqual(network["error"], NETWORK_ACCESS_MESSAGE)
        self.assertEqual(results.discovery_failure(DiscoveryFailure("Limit reached")),
                         {"state": "failed", "error": "Limit reached"})

    def test_order_message_distinguishes_saved_selection_from_live_steam_order(self):
        settings = {"home": "pl", "order": "top_selling"}
        saved = DiscoveryRequest(identifier="selection", app_ids=("10",), **settings)
        live = DiscoveryRequest(identifier="76561198000000000", **settings)
        self.assertIn("saved selection", results.analysis_message(saved))
        self.assertIn("Top Selling", results.analysis_message(live))
