"""Exercise worker turns deterministically without sleeps or network access."""

import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from steam_price_polisher.batching import BatchPolicy
from steam_price_polisher.configuration import ComparisonConfig
from steam_price_polisher.http_client import HttpClientError
from steam_price_polisher.jobs import BusyError, JobManager
from steam_price_polisher.models import RegionalPriceResult, StorePrice, WishlistItem, WishlistResult
from tests.batch_fixtures import BatchHttpFixture


class FairSchedulingTests(unittest.TestCase):
    def setUp(self):
        self.directory = self.enterContext(tempfile.TemporaryDirectory())
        self.http = BatchHttpFixture(lambda app, region, currency: RegionalPriceResult.available(
            StorePrice(region, currency, int(app), 100, 100 - int(app)), 'Game ' + app))
        self.enterContext(patch('steam_price_polisher.job_runner.UrllibJsonHttpClient', return_value=self.http))
        self.enterContext(patch('steam_price_polisher.job_runner._load_rates', self.rates))
        self.config = ComparisonConfig.from_regions(['us', 'de'])
        self.wide = ComparisonConfig.from_regions(['us', 'de', 'gb'])
        self.manager = self.make_manager()

    @staticmethod
    def rates(job, *args):
        job.update(state='running')
        return dict.fromkeys(job.config.currencies, 1)

    def make_manager(self, **kwargs):
        manager = JobManager(self.directory, start_worker=False, **kwargs)
        manager.gate.wait = lambda **kwargs: None
        return manager

    def turn(self, expected):
        job = self.manager.queue.get_nowait()
        try:
            self.assertIs(job, expected)
            self.manager._run_turn(job)
        finally:
            self.manager.queue.task_done()

    def assert_drained(self):
        self.assertEqual(self.manager.queue.unfinished_tasks, 0)
        self.assertFalse(self.manager._paused)

    def test_six_calls_finish_and_a_cached_job_can_pass_a_wider_job(self):
        first = self.manager.submit('', self.config, 'first', app_ids=['1'])
        wide = self.manager.submit('', self.wide, 'wide', app_ids=['2'])
        cached = self.manager.submit('', self.config, 'cached', app_ids=['1'])
        self.turn(first)
        self.assertEqual(first.data['state'], 'complete')
        self.assertEqual(len(self.http.calls), 6)
        connections = []
        connect = sqlite3.connect

        def track_connect(*args, **kwargs):
            connection = connect(*args, **kwargs)
            connections.append(connection)
            return connection

        with patch('sqlite3.connect', track_connect):
            self.turn(wide)
        self.assertEqual(wide.data['state'], 'running')
        self.assertTrue(connections)
        for connection in connections:
            with self.assertRaises(sqlite3.ProgrammingError):
                connection.execute('SELECT 1')
        self.assertEqual(len(self.http.calls), 12)
        self.turn(cached)
        self.assertEqual(cached.data['state'], 'complete')
        self.assertEqual(len(self.http.calls), 12)
        self.turn(wide)
        self.assertEqual(wide.data['state'], 'complete')
        self.assertEqual(len(self.http.calls), 14)
        self.assert_drained()

    def test_retry_counts_toward_turn_and_resumed_offer_uses_the_cache(self):
        first = self.manager.submit('', self.config, 'first', app_ids=['1'])
        second = self.manager.submit('', self.config, 'second', app_ids=['1'])
        fetch = self.http.get_json
        attempts = 0

        def throttle_once(*args):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise HttpClientError('Throttled', transient=True, status_code=429, retry_after=1)
            return fetch(*args)

        with patch.object(self.http, 'get_json', throttle_once):
            self.turn(first)
            self.assertEqual(attempts, 6)
            self.assertEqual(first.data['state'], 'running')
            self.turn(second)
            self.assertEqual(attempts, 7)
            self.turn(first)
            self.assertEqual(attempts, 7)
        self.assertEqual(first.data['state'], 'complete')
        self.assertEqual(second.data['state'], 'complete')
        self.assert_drained()

    def test_failure_after_resume_releases_owner_and_keeps_other_results(self):
        first = self.manager.submit('', self.wide, 'first', app_ids=['1'])
        second = self.manager.submit('', self.config, 'second', app_ids=['2'])
        self.turn(first)
        self.turn(second)
        with patch.object(self.http, 'get_json', side_effect=RuntimeError('test failure')):
            self.turn(first)
        self.assertEqual(first.data['state'], 'failed')
        self.assertEqual(second.data['state'], 'complete')
        retry = self.manager.submit('', self.wide, 'first', app_ids=['1'])
        self.turn(retry)
        self.assertEqual(retry.data['state'], 'complete')
        self.assert_drained()

    def test_one_job_finishes_in_one_pickup(self):
        job = self.manager.submit('', self.wide, 'solo', app_ids=['1'])
        self.turn(job)
        self.assertEqual(job.data['state'], 'complete')
        self.assertEqual(len(self.http.calls), 8)
        self.assert_drained()

    def test_paused_work_rechecks_prices_filled_during_another_turn(self):
        first = self.manager.submit('', self.wide, 'first', app_ids=['1'])
        second = self.manager.submit('', self.wide, 'second', app_ids=['1'])
        self.turn(first)
        self.turn(second)
        self.assertEqual(len(self.http.calls), 8)
        self.turn(first)
        self.assertEqual(len(self.http.calls), 8)
        self.assertEqual(first.data['state'], 'complete')
        row = first.snapshot()['items'][0]
        self.assertEqual(row['default_prices']['gb']['source'], 'cache')
        self.assertEqual(row['default_prices']['gb']['amount'], 1)
        self.assert_drained()

    def test_rotation_retains_rows_and_new_arrivals_cannot_overtake_a_waiting_turn(self):
        self.manager = self.make_manager(batch_policy=BatchPolicy(price_size=1))
        a = self.manager.submit('', self.config, 'a', app_ids=['1', '2', '3'])
        b = self.manager.submit('', self.config, 'b', app_ids=['4', '5'])
        self.turn(a)
        self.assertEqual(len(a.data['items']), 1)
        c = self.manager.submit('', self.config, 'c', app_ids=['6'])
        for job in (b, a, c, b, a):
            self.turn(job)
        for job, ids in ((a, ['1', '2', '3']), (b, ['4', '5']), (c, ['6'])):
            self.assertEqual(job.data['state'], 'complete')
            self.assertEqual([row['app_id'] for row in job.snapshot()['items']], ids)
        self.assertEqual(len(self.http.calls), 36)
        self.assert_drained()

    def test_cancel_between_turns_preserves_rows_and_frees_capacity_even_after_dequeue(self):
        for dequeued in (False, True):
            with self.subTest(dequeued=dequeued):
                self.manager = self.make_manager(max_jobs=2, batch_policy=BatchPolicy(price_size=1))
                ids = ['3', '4'] if dequeued else ['1', '2']
                a = self.manager.submit('', self.config, 'a', app_ids=ids)
                b = self.manager.submit('', self.config, 'b', app_ids=ids[:1])
                self.turn(a)
                with self.assertRaises(BusyError):
                    self.manager.submit('', self.config, 'a', app_ids=ids)
                if dequeued:
                    self.turn(b)
                    self.assertIs(self.manager.queue.get_nowait(), a)
                self.manager.cancel_job(a)
                self.assertEqual(a.data['state'], 'cancelled')
                self.assertEqual(len(a.data['items']), 1)
                retry = self.manager.submit('', self.config, 'a', app_ids=ids[:1])
                if dequeued:
                    self.manager._run_turn(a)
                    self.manager.queue.task_done()
                else:
                    self.turn(b)
                self.turn(retry)
                self.assertEqual(retry.data['state'], 'complete')
                self.assert_drained()
        self.assertEqual(len(self.http.calls), 12)

    def test_sort_prefetch_yields_before_first_row_and_retains_global_order(self):
        for i, order in enumerate(('name', 'price', 'discount')):
            with self.subTest(order=order):
                self.manager = self.make_manager(batch_policy=BatchPolicy(price_size=1, metadata_size=1))
                ids = [str(10 * (i + 1) + j) for j in range(7)]
                steam = self.enterContext(patch('steam_price_polisher.job_runner.SteamClient'))
                items = tuple(WishlistItem(value) for value in reversed(ids))
                steam.return_value.get_wishlist.return_value = WishlistResult(items, 'test')
                large = self.manager.submit('76561198000000000', self.config, 'large', order)
                small = self.manager.submit('', self.config, 'small', app_ids=['9'])
                before = len(self.http.calls)
                self.turn(large)
                self.assertEqual(len(self.http.calls) - before, 6)
                self.assertEqual(len(large.data['items']), 0)
                self.turn(small)
                self.turn(large)
                self.assertEqual([row['app_id'] for row in large.snapshot()['items']], ids)
                steam.return_value.get_wishlist.assert_called_once()
                self.assert_drained()
