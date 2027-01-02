"""Synthetic StoreBrowse fixtures for one-hop regional identity checks."""
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from steam_price_polisher.analysis import AnalysisRunner
from steam_price_polisher.batching import CachedBatchPriceService, SteamBatchProvider
from steam_price_polisher.cache import SQLiteCache
from steam_price_polisher.configuration import RegionConfig
from steam_price_polisher.http_client import HttpClientError
from steam_price_polisher.models import WishlistItem
from steam_price_polisher.product_identity import developers_agree, triggers
from steam_price_polisher.results import comparison_row
from steam_price_polisher.storefront_evidence import CreatorCredit, listing_evidence
from tests.test_storefront_evidence import PL, US, browse, item, package, quote

DE = RegionConfig("de", "EUR")
EMPTY = {"success": True, "data": []}
DENIED = item(success=15, visible=False, unvailable_for_country_restriction=True)


def game(app, **fields):
    defaults = dict(visible=True, type=0, basic_info={"developers": [{"name": "Studio"}]})
    return item(app, **(defaults | fields))


class IdentityFixture(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "cache.sqlite3"
        self.now = 10000
        self.calls = []
        self.games = {
            ("pl", "1"): game(1, related_items={"parent_appid": 2}),
            ("de", "1"): DENIED, ("us", "1"): DENIED,
            ("pl", "2"): dict(DENIED, id=2, appid=2),
            ("de", "2"): game(2, best_purchase_option=package(packageid=21, final_price_in_cents="150"),
                              basic_info={"developers": [{"name": "Port"}, {"name": "Studio",
                                          "creator_clan_account_id": 3}], "publishers": [{"name": "Other"}]}),
            ("us", "2"): game(2),
        }
        self.prices = {("pl", "1"): quote(), ("de", "2"): quote(200, "EUR"), ("us", "2"): quote(300, "USD")}

    def get_json(self, url):
        self.calls.append(url)
        query = parse_qs(urlsplit(url).query)
        if "input_json" in query:
            body = json.loads(query["input_json"][0])
            country = body["context"]["country_code"].lower()
            if "query" in body:
                return self.child_query(body)
            return browse(*(self.games[country, str(entry["appid"])] for entry in body["ids"]))
        country = query["cc"][0]
        if getattr(self, "fail_target", False) and country == "de" and query["appids"] == ["2"]:
            raise HttpClientError("Timeout", transient=True)
        return {key: self.prices.get((country, key), {"success": False})
                for key in query["appids"][0].split(",")}

    def child_query(self, body):
        return {"response": {"metadata": {"start": 0, "count": 0, "total_matching_records": 0}}}

    def service(self, enabled=True):
        self.cache = SQLiteCache(self.path, clock=lambda: self.now)
        return CachedBatchPriceService(SteamBatchProvider(self), self.cache, clock=lambda: self.now,
                                       match_parents=enabled)


class IdentityTests(IdentityFixture):
    def test_direct_parent_each_country_uses_own_prices_and_offers_and_reopens(self):
        for home, others in [(DE, (US, PL)), (PL, (DE, US)), (US, (PL, DE))]:
            runner = AnalysisRunner(self.service(), home=home, alternatives=others)
            row, = runner.run([WishlistItem("1")], {"PLN": 1, "EUR": 1, "USD": 1})
            self.assertEqual(row.comparison.app_id, "1")
            self.assertEqual(row.comparison.home_price.amount, {"de": 2, "pl": 12, "us": 3}[home.region])
            self.assertEqual(row.best_offers["de"]["id"], 21)
            self.assertEqual(row.best_offers["us"]["status"], "unavailable")
            public = comparison_row(row, manually_added=True, creator_ids=None)
            self.assertTrue(public["regional_identity"]["de"]["original"]["listing"]["value"]["country_restricted"])
            self.assertEqual(public["storefront_evidence"]["de"]["app_id"], "2")
            self.assertEqual(self.cache.get_price("1", "de", "EUR").result.price, None)
            self.assertEqual(self.cache.get_price("2", "de", "EUR").result.price.amount, 2)
            self.assertEqual(len(self.calls), 10)
        self.now += 3601
        self.games["pl", "1"] = game(1)
        service = self.service()
        service.prepare(["1"], [PL, DE])
        self.assertFalse(service.identities)

    def test_resolve_before_price_and_discount_ordering(self):
        for country, currency in [("pl", "PLN"), ("de", "EUR")]:
            self.games[country, "3"] = game(3)
            self.prices[country, "3"] = quote(190, currency)
        self.prices["de", "2"]["data"]["price_overview"].update(initial=400, discount_percent=50)
        for order, basis, expected in [("price", "best", "1"), ("discount", "game", "1"), ("price", "game", "3")]:
            runner = AnalysisRunner(self.service(), home=DE, alternatives=(PL,))
            rows = list(runner.run([WishlistItem("3"), WishlistItem("1")], {"PLN": 1},
                                   order=order, offer_basis=basis))
            self.assertEqual(rows[0].app_id, expected)
            self.assertTrue(all(row.comparison for row in rows))

    def test_bad_target_in_one_country_does_not_hide_sibling(self):
        self.prices["de", "2"] = quote(200, "USD")
        service = self.service()
        service.prepare(["1"], [DE, US, PL])
        self.assertEqual(service.effective_id("1", "us"), "2")
        self.assertEqual(service.effective_id("1", "de"), "1")
        self.assertTrue(service.effective_evidence("1", "de").listing.value.country_restricted)

    def test_disabled_matching_and_explicit_selections_stay_separate(self):
        disabled = self.service(False)
        disabled.prepare(["1"], [PL, DE])
        self.assertFalse(disabled.identities)
        cached = self.service()
        cached.prepare(["2"], [PL, DE])
        self.assertEqual(cached.effective_id("2", "pl"), "1")
        both = self.service()
        both.prepare(["1", "2"], [PL, DE])
        self.assertFalse(both.identities)
        self.assertEqual(len(self.calls), 8)

    def test_fresh_override_with_or_without_restriction_never_borrows_a_quote(self):
        for region in [DE, US]:
            self.games[region.region, "1"] = game(1, type=14, name="Alias",
                store_url_path_override="http://store.steampowered.com/app/2/",
                unvailable_for_country_restriction=region is US,
                related_items={"parent_appid": 2} if region is US else {})
        service = self.service()
        service.prepare(["1"], [DE, US])
        for country in ("de", "us"):
            facts = service.storefront_evidence("1", country)
            self.assertEqual(triggers(facts, self.now), (country == "us", 2))
            self.assertEqual(service.identities["1", country].reason, "store_override")
            self.assertEqual(service.effective_id("1", country), "1")
            self.assertIsNone(facts.quote.value.final)
        self.assertEqual(len(self.calls), 6)

    def test_no_override_chains_loops_or_conflicting_parents(self):
        self.games["de", "1"] = game(1, store_url_path_override="/app/2/")
        self.games["de", "2"] = game(2, store_url_path_override="/app/1/")
        self.games["us", "1"] = game(1, store_url_path_override="app/2", related_items={"parent_appid": 4})
        service = self.service()
        service.prepare(["1"], [DE, US])
        self.assertFalse(service.identities)
        self.assertEqual(len(self.calls), 5)

    def test_no_trigger_for_missing_quote_denial_or_release_flags(self):
        for i, fields in enumerate([{"success": 15}, {"visible": False}, {"unlisted": True},
                                    {"is_coming_soon": True}, {"is_free_temporarily": True}, {}], 10):
            self.games["de", str(i)] = item(i, **fields)
        service = self.service()
        ids = list(map(str, range(10, 16)))
        service.prepare(ids, [DE])
        for key in ids:
            self.assertEqual(triggers(service.storefront_evidence(key, "de"), self.now), (False, None))
        self.assertEqual(len(self.calls), 2)

    def test_reject_incompatible_linked_games_and_conflicting_original(self):
        cases = [dict(type=4), dict(type=11), dict(name="Example with RTX"), dict(basic_info={}),
                 dict(basic_info={"developers": [{"name": "Unrelated"}]}), dict(visible=False),
                 dict(related_items={"dlc_parent_appids": [10]}), dict(related_items={"parent_appid": 1})]
        for fields in cases:
            self.now += 30000
            self.games["de", "2"] = game(2, **fields)
            service = self.service()
            service.prepare(["1"], [PL, DE])
            self.assertFalse(service.identities, fields)
        self.now += 30000
        self.games["de", "2"] = game(2)
        self.prices["de", "1"] = quote(900, "EUR")
        service = self.service()
        service.prepare(["1"], [PL, DE])
        self.assertEqual(service.get_regional_price("1", "de", "EUR").result.price.amount, 9)

    def test_old_schema_evidence_cannot_supply_a_missing_subtype_or_developer(self):
        self.service().prepare(["1"], [PL])
        with closing(sqlite3.connect(self.path)) as db, db:
            raw, = db.execute("SELECT evidence FROM batch_observations WHERE kind='metadata'").fetchone()
            fields = json.loads(raw)
            for key in ("app_type", "developer_credits", "publisher_credits", "store_override_id", "invalid_override"):
                del fields[key]
            db.execute("UPDATE batch_observations SET evidence=? WHERE kind='metadata'", (json.dumps(fields),))
        service = self.service()
        service.prepare(["1"], [PL, DE])
        listing = service.storefront_evidence("1", "pl").listing.value
        self.assertEqual(listing.parent_app_id, 2)
        self.assertIsNone(listing.app_type)
        self.assertFalse(service.identities)
        self.assertEqual(len(self.calls), 4)

    def test_stale_target_fallback_is_not_a_substitute(self):
        self.service().prepare(["1"], [PL, DE])
        self.now += 3601
        self.fail_target = True
        service = self.service()
        service.prepare(["1"], [DE, PL])
        self.assertFalse(service.identities)
        self.assertEqual(service.storefront_evidence("2", "de").quote.origin, "stale cache")

    def test_no_price_from_metadata_or_package_alone(self):
        self.prices["de", "2"] = EMPTY
        service = self.service()
        service.prepare(["1"], [PL, DE])
        self.assertEqual(service.identities["1", "de"].reason, "unpriced_parent")
        self.assertIsNone(service.get_regional_price("1", "de", "EUR").result.price)
        self.assertEqual(service.best_offers("1", [DE])["de"]["status"], "unavailable")

    def test_giveaway_deadline_is_local_to_the_matched_app(self):
        self.games["de", "2"]["best_purchase_option"] = package(
            is_free_to_keep=True, free_to_keep_ends=self.now + 300)
        self.prices["de", "2"] = EMPTY
        row, = AnalysisRunner(self.service(), home=PL, alternatives=(DE,)).run([WishlistItem("1")], {"EUR": 1})
        self.assertEqual(row.claim_deadlines, {"de": self.now + 300})
        self.assertEqual(row.default_prices["de"]["amount"], 0)
        self.assertEqual(row.default_prices["pl"]["amount"], 12)
        self.assertEqual(row.storefront_evidence["de"].app_id, "2")

    def test_name_fallback_cannot_bridge_contradictory_creator_ids(self):
        self.games["us", "1"] = game(1, related_items={"parent_appid": 2},
            basic_info={"developers": [{"name": "Studio", "creator_clan_account_id": 99}]})
        self.prices["us", "1"] = quote(400, "USD")
        service = self.service()
        service.prepare(["1"], [PL, US, DE])
        self.assertFalse(service.identities)

    def test_multiple_parents_leave_the_original_restriction(self):
        self.games["us", "1"] = game(1, related_items={"parent_appid": 3})
        self.prices["us", "1"] = quote(400, "USD")
        service = self.service()
        service.prepare(["1"], [DE, US, PL])
        self.assertFalse(service.identities)
        self.assertEqual(len(self.calls), 6)

    def test_shared_direct_target_reuses_the_cache_after_a_worker_turn(self):
        service = self.service()
        service.provider.should_yield = lambda attempts: attempts == 4
        steps = service.prepare_steps(["1"], [PL, DE])
        self.assertIsNone(next(steps))
        self.service().prepare(["2"], [DE])
        self.assertEqual(list(steps), [])
        self.assertEqual(len(self.calls), 6)
        self.assertEqual(service.effective_id("1", "de"), "2")

    def test_validation_preserves_zero_and_distinguishes_item_type(self):
        for path in ["https://example.com/app/2", "/sub/2", "/app/0", "/app/4294967296",
                     "//store.steampowered.com/app/2", "/app/2/../3", "app/2?x=3"]:
            self.assertIsNone(listing_evidence(item(store_url_path_override=path), 1).store_override_id)
        self.assertEqual(listing_evidence(game(1), 1).app_type, 0)
        self.assertIsNone(listing_evidence(item(item_type=0), 1).app_type)
        self.assertIsNone(listing_evidence(item(type=False), 1).app_type)

    def test_developer_agreement_is_symmetric(self):
        a, b, c = (CreatorCredit(name, i) for i, name in enumerate("ABC", 1))
        for left, right, expected in [
            ((a, b), (b, a), True), ((a,), (b, a), True), ((a, b), (b, c), False),
            ((a,), (CreatorCredit("A", None),), True), ((a,), (CreatorCredit("A", 4),), False),
            ((a,), (CreatorCredit("Alias", 1),), True), ((a,), (), False), ((a,), None, False),
            ((a,), (a, CreatorCredit("A", 4)), False),
        ]:
            self.assertEqual(developers_agree(left, right), expected)
            self.assertEqual(developers_agree(right, left), expected)
