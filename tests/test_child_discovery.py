"""Regional child discovery through the regular batched comparison worker."""

import json
from unittest import TestCase
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

from steam_price_polisher.analysis import AnalysisRunner
from steam_price_polisher.batching import BatchPolicy, SteamBatchProvider
from steam_price_polisher.child_discovery import ChildQueryCache, PAGE_SIZE, query_url
from steam_price_polisher.games import GameSearch
from steam_price_polisher.http_client import HttpClientError, JsonHttpClient
from steam_price_polisher.job_runner import Cancelled
from steam_price_polisher.models import WishlistItem
from steam_price_polisher.request_policy import RetryingJsonHttpClient, RetryPolicy
from tests.test_product_identity import DE, DENIED, EMPTY, PL, US, IdentityFixture, game
from tests.test_storefront_evidence import package, quote


def child(app=1, parent=2, **fields):
    return game(app, item_type=0, related_items={"parent_appid": parent}, **fields)


def page(*items, start=0, total=None):
    return {"response": {
        "metadata": {"start": start, "count": len(items),
                     "total_matching_records": len(items) if total is None else total},
        "ids": [{"appid": item["id"]} for item in reversed(items)],
        "store_items": list(items),
    }}


def request(url):
    return json.loads(parse_qs(urlsplit(url).query)["input_json"][0])


class ChildTests(IdentityFixture):
    def setUp(self):
        super().setUp()
        self.child_query = Mock(return_value=page(child(), child(4, type=11), child(5, type=4)))
        self.games["pl", "1"] = child(best_purchase_option=package(packageid=33, final_price_in_cents="900"))

    def test_reverse_prices_and_offers_reopen_and_swap_baseline(self):
        for home, others in [(PL, (US, DE)), (DE, (PL, US)), (US, (DE, PL))]:
            service = self.service()
            runner = AnalysisRunner(service, home=home, alternatives=others)
            row, = runner.run([WishlistItem("2")], {"PLN": 1, "EUR": 1, "USD": 1})
            self.assertEqual(row.comparison.app_id, "2")
            self.assertEqual(row.comparison.home_price.amount, {"de": 2, "pl": 12, "us": 3}[home.region])
            self.assertEqual(row.best_offers["pl"]["id"], 33)
            self.assertEqual(row.best_offers["de"]["id"], 21)
            self.assertEqual(row.storefront_evidence["pl"].app_id, "1")
            self.assertTrue(row.regional_identity["pl"].original.listing.value.country_restricted)
            self.assertEqual(row.regional_identity["pl"].reason, "reverse_child")
            self.assertIsNone(self.cache.get_price("2", "pl", "PLN").result.price)
            self.assertEqual(row.live_requests, 9 if home == PL else 0)
        self.child_query.assert_called_once()
        body = self.child_query.call_args.args[0]
        self.assertEqual(body["context"], {"country_code": "PL", "language": "english"})
        self.assertEqual(body["query"]["filters"]["parent_appids"], [2])
        self.assertEqual(body["data_request"], {"include_basic_info": True, "include_best_purchase_option": False})

    def test_batched_parents_use_returned_ids_before_sorting(self):
        self.games["de", "6"] = game(6)
        self.games["pl", "6"] = dict(DENIED, id=6, appid=6)
        self.games["pl", "7"] = child(7, 6)
        self.prices["pl", "7"] = quote(550)
        self.prices["de", "6"] = quote(400, "EUR")
        self.child_query.return_value = page(child(7, 6), child())
        runner = AnalysisRunner(self.service(), home=PL, alternatives=(DE,))
        rows = list(runner.run([WishlistItem("2"), WishlistItem("6")], {"EUR": 1}, order="price"))
        self.assertEqual([(row.app_id, row.comparison.home_price.amount) for row in rows], [("6", 5.5), ("2", 12)])
        self.assertEqual(self.child_query.call_args.args[0]["query"]["filters"]["parent_appids"], [2, 6])
        self.assertEqual(len(self.calls), 7)

    def test_discovery_never_overrides_an_independent_local_check(self):
        for actual, price in [(game(1), quote()), (child(name="Deluxe"), quote()), (child(), quote(100, "USD")),
                              (child(), EMPTY), (child(type=4), quote())]:
            self.now += 30000
            self.games["pl", "1"] = actual
            self.prices["pl", "1"] = price
            service = self.service()
            service.prepare(["2"], [PL, US])
            self.assertEqual(service.effective_id("2", "pl"), "2")
            if price == EMPTY:
                self.assertEqual(service.identities["2", "pl"].reason, "unpriced_child")

    def test_empty_ambiguous_mismatched_and_unrelated_results_do_not_fetch_prices(self):
        for response in [page(), page(child(), child(8)), page(child(name="Example with RTX")),
                         page(child(5, type=11)), page(child(3, 10)), page(child(2, 2)),
                         page(child(basic_info={"developers": [{"name": "Other"}]}))]:
            self.now += 30000
            self.calls.clear()
            self.child_query.return_value = response
            service = self.service()
            service.prepare(["2"], [DE, PL])
            self.assertEqual(len(self.calls), 5)
            self.assertFalse(service.identities)
            self.assertTrue(service.effective_evidence("2", "pl").listing.value.country_restricted)

    def test_search_suggestion_reuses_only_fresh_country_links(self):
        search = GameSearch(lambda: self.now)
        client = Mock(get_json=Mock(return_value=page(child())))
        for country, age, expected in [("de", 0, 1), ("pl", 601, 1), ("pl", 0, 0)]:
            self.now += 30000
            search.search(client, "Example", country)
            self.now += age
            self.child_query.reset_mock()
            service = self.service()
            service.game_search = search
            service.prepare(["2"], [DE, PL])
            self.assertEqual(service.effective_id("2", "pl"), "1")
            self.assertEqual(self.child_query.call_count, expected)
            self.assertEqual(service.best_offers("2", [PL])["pl"]["id"], 33)

    def test_second_page_can_make_a_first_page_match_ambiguous(self):
        first = [child(n, name="Unrelated") for n in range(10, 10 + PAGE_SIZE - 1)]
        self.child_query.side_effect = [
            page(child(), *first, total=PAGE_SIZE + 1),
            page(child(8), start=PAGE_SIZE, total=PAGE_SIZE + 1),
        ]
        service = self.service()
        service.prepare(["2"], [PL, DE])
        self.assertEqual(self.child_query.call_count, 2)
        self.assertFalse(service.identities)
        self.assertEqual(len(self.calls), 6)

    def test_empty_query_does_not_hide_a_new_local_listing(self):
        cache = ChildQueryCache()
        self.child_query.return_value = page()
        first = self.service()
        first.child_queries = cache
        first.prepare(["2"], [PL, DE])
        self.assertFalse(first.identities)
        self.service().prepare(["1"], [PL])
        second = self.service()
        second.child_queries = cache
        second.prepare(["2"], [PL, DE])
        self.assertEqual(second.effective_id("2", "pl"), "1")
        self.child_query.assert_called_once()

    def test_recheck_after_yield_uses_another_jobs_child(self):
        service = self.service()
        service.provider.should_yield = lambda attempts: attempts >= 4
        steps = service.prepare_steps(["2"], [PL, DE])
        self.assertIsNone(next(steps))
        self.service().prepare(["1"], [PL])
        self.assertEqual(list(steps), [])
        self.child_query.assert_not_called()
        self.assertEqual(service.effective_id("2", "pl"), "1")

    def test_failed_query_is_retried_on_next_job_and_expired_links_are_rediscovered(self):
        self.child_query.side_effect = [HttpClientError("timeout", transient=True), page(child()), page()]
        for elapsed, expected in [(0, "2"), (0, "1"), (3601, "2")]:
            self.now += elapsed
            service = self.service()
            service.prepare(["2"], [US, PL])
            self.assertEqual(service.effective_id("2", "pl"), expected)
        self.assertEqual(self.child_query.call_count, 3)

    def test_only_complete_queries_are_reused_and_empty_results_expire(self):
        cache = ChildQueryCache()
        self.child_query.side_effect = [page(child(), total=2), page(), page(child())]
        for elapsed, count, expected in [(0, 1, "2"), (0, 2, "2"), (599, 2, "2"), (1, 3, "1")]:
            self.now += elapsed
            service = self.service()
            service.child_queries = cache
            service.prepare(["2"], [PL, DE])
            self.assertEqual(self.child_query.call_count, count)
            self.assertEqual(service.effective_id("2", "pl"), expected)
            self.assertTrue(service.storefront_evidence("2", "pl").listing.value.country_restricted)
            self.assertIsNone(cache.get("de", "2", self.now))

    def test_no_query_for_usable_original_or_missing_source(self):
        self.service().prepare(["2"], [PL])
        self.now += 30000
        self.prices["pl", "2"] = quote(1300)
        self.service().prepare(["2"], [PL, DE])
        self.child_query.assert_not_called()


class QueryTests(TestCase):
    def setUp(self):
        self.client = Mock(spec=JsonHttpClient)
        self.first = [child(n) for n in range(10, 10 + PAGE_SIZE)]

    def discover(self, *pages, ids=("2",), policy=BatchPolicy()):
        self.client.get_json.side_effect = pages
        provider = SteamBatchProvider(self.client, policy=policy)
        return [children for _, children in provider.discover_children(ids, "pl", lambda batch: set())]

    def test_pagination_requires_a_complete_stable_set(self):
        initial = page(*self.first, total=PAGE_SIZE + 1)
        last = page(child(), start=PAGE_SIZE, total=PAGE_SIZE + 1)
        result, = self.discover(initial, last)
        self.assertEqual(len(result), PAGE_SIZE + 1)
        self.assertEqual(request(self.client.get_json.call_args.args[0])["query"]["start"], PAGE_SIZE)
        for incomplete in [page(child()), page(child(10), start=PAGE_SIZE, total=PAGE_SIZE + 1),
                           page(child(), start=PAGE_SIZE, total=PAGE_SIZE + 2), HttpClientError("timeout")]:
            self.assertEqual(self.discover(initial, incomplete), [])
        self.assertEqual(self.discover(initial, policy=BatchPolicy(recovery_calls=1)), [])

    def test_malformed_pages_do_not_supply_partial_candidates(self):
        bad_ids = page(child())
        bad_ids["response"]["ids"] = [{"appid": 42}]
        for invalid in [None, {}, bad_ids, page(child(), child()), page(child(), total=3),
                        page(dict(child(), appid=9)), page(dict(child(), item_type=1)), page(child(4, 99))]:
            self.assertEqual(self.discover(invalid), [])

    def test_url_budget_and_failed_batch_preserve_successful_siblings(self):
        budget = len(query_url(["2"], "de", 300))
        batches = self.discover(page(child()), HttpClientError("timeout"), page(child(8, 4)),
                                ids=("2", "3", "2", "4"), policy=BatchPolicy(url_bytes=budget))
        self.assertEqual([list(batch) for batch in batches], [["1"], ["8"]])
        self.assertEqual(self.client.get_json.call_count, 3)
        self.assertTrue(all(len(call.args[0]) <= budget for call in self.client.get_json.call_args_list))

    def test_rate_limit_obeys_attempt_budget_and_never_splits(self):
        self.client.get_json.side_effect = HttpClientError("slow down", transient=True, status_code=429)
        http = RetryingJsonHttpClient(self.client, policy=RetryPolicy(max_attempts=3), sleep=lambda _: None)
        provider = SteamBatchProvider(http, policy=BatchPolicy(attempt_budget=2))
        self.assertEqual(list(provider.discover_children(["2", "3"], "pl", lambda batch: set())), [])
        self.assertEqual(http.attempts, 2)

    def test_cancel_between_pages_drops_incomplete_batch(self):
        self.client.get_json.return_value = page(*self.first, total=PAGE_SIZE + 1)
        provider = SteamBatchProvider(self.client, should_yield=lambda attempts: attempts >= 1)
        steps = provider.discover_children(["2"], "pl", lambda batch: set())
        self.assertIsNone(next(steps))
        provider.check = Mock(side_effect=Cancelled)
        with self.assertRaises(Cancelled):
            next(steps)
        self.assertEqual(self.client.get_json.call_count, 1)
