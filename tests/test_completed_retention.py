"""Completed comparisons retain their public JSON within a separate byte budget."""
import json
import time
import unittest
from unittest.mock import patch

from steam_price_polisher.configuration import ComparisonConfig
from steam_price_polisher.web_app import JobManager, WebApplication


class CompletedRetentionTests(unittest.TestCase):
    def setUp(self):
        self.manager = JobManager(".", start_worker=False)
        self.app = WebApplication(self.manager)

    def submit(self):
        job = self.manager.submit("example", ComparisonConfig(), "test")
        self.manager.queue.get_nowait()
        self.manager.queue.task_done()
        return job

    def read(self, job):
        status = []
        env = {"REQUEST_METHOD": "GET", "PATH_INFO": f"/api/jobs/{job.id}",
               "HTTP_HOST": self.app.host, "HTTP_AUTHORIZATION": "Bearer " + job.token}
        body = b"".join(self.app(env, lambda code, headers: status.append(code)))
        self.assertEqual(status, ["200 OK"])
        return json.loads(body)

    def prune(self):
        with self.manager.lock:
            self.manager._prune_completed(time.monotonic())

    def test_terminal_responses_match_active_rows_without_retaining_the_originals(self):
        for state in ("complete", "partial", "failed", "cancelled"):
            with self.subTest(state=state):
                job = self.submit()
                job.update(state="running", total=2, warnings=["Żółć"])
                row = {"app_id": "1", "name": 'A "quoted" title', "developers": ("Łódź",),
                       "comparison": {"alternatives": ({"amount_in_home": 19.99},) * 100}}
                job.append(row)
                job.append({"app_id": "2", "skipped": {"reason": "No price"}})
                expected = self.read(job)
                expected["state"] = state
                job.update(state=state)
                row.clear()
                self.assertLess(job.retained_bytes, len(json.dumps(expected).encode()))
                self.assertEqual(self.read(job), expected)
                self.assertEqual(self.read(job), expected)
                self.assertEqual(job.snapshot()["items"][0]["developers"], ("Łódź",))

    def test_exact_budget_keeps_result_and_one_byte_less_evicts_it(self):
        self.assertEqual(self.manager.completed_bytes, 64 * 1024 * 1024)
        job = self.submit()
        job.update(state="complete", items=[{"app_id": "1", "name": "a" * 10000}])
        self.manager.completed_bytes = job.retained_bytes + 1
        with patch("steam_price_polisher.web_app.json.dumps", side_effect=AssertionError), \
                patch("steam_price_polisher.web_app.zlib.decompress", side_effect=AssertionError):
            self.prune()
            self.assertIs(self.manager.get(job.id, job.token), job)
            self.manager.completed_bytes -= 1
            self.prune()
            self.assertIs(self.manager.get(job.id, job.token), job)
            self.manager.completed_bytes -= 1
            self.prune()
            self.assertIsNone(self.manager.get(job.id, job.token))

    def test_worker_retains_all_rows_when_uncompressed_result_exceeds_budget(self):
        self.manager.completed_bytes = 16 * 1024
        job = self.submit()
        rows = [{"app_id": str(i), "best_offers": {"pl": {"name": "Offer " * 200}}}
                for i in range(50)]
        self.assertGreater(len(json.dumps(rows).encode()), self.manager.completed_bytes)

        def finish(job):
            job.update(state="running", total=len(rows))
            for row in rows:
                job.append(row)
            job.update(state="complete")

        self.manager.runner = finish
        self.manager.execute(job)
        self.assertEqual(self.read(job)["items"], rows)
        self.assertEqual(self.read(job)["items"], rows)
        self.assertIsNone(self.manager.get(job.id, "x" * 43))

    def test_rejected_newer_result_consumes_neither_bytes_nor_slot(self):
        small = self.submit()
        small.update(state="complete")
        small.updated -= 5
        large = self.submit()
        large.update(state="partial", items=[{"app_id": "1", "name": "Example"}])
        self.manager.completed_bytes = small.retained_bytes
        self.manager.max_completed_jobs = 1
        self.prune()
        self.assertIsNone(self.manager.get(large.id, large.token))
        self.assertIs(self.manager.get(small.id, small.token), small)

    def test_aggregate_budget_prefers_recent_results_and_preserves_active_work(self):
        older = self.submit()
        older.update(state="complete")
        older.updated -= 5
        newer = self.submit()
        newer.update(state="complete")
        active = self.submit()
        self.manager.completed_bytes = older.retained_bytes + newer.retained_bytes - 1
        self.prune()
        self.assertEqual(set(self.manager.jobs), {newer.id, active.id})
        newer.updated -= 3600
        active.updated -= 3600
        self.prune()
        self.assertEqual(set(self.manager.jobs), {active.id})

    def test_removal_updates_charge_and_response_without_unpacking_remaining_rows(self):
        job = self.submit()
        job.update(state="complete", total=2, items=[{"app_id": "1", "name": "First"},
                                                    {"app_id": "2", "name": "Second"}])
        original_size = job.retained_bytes
        with patch("steam_price_polisher.web_app.zlib.decompress", side_effect=AssertionError):
            job.remove_titles(["1"])
        self.assertLess(job.retained_bytes, original_size)
        self.manager.completed_bytes = job.retained_bytes
        self.prune()
        result = self.read(job)
        self.assertEqual(result["items"], [{"app_id": "2", "name": "Second"}])
        self.assertEqual(result["total"], 1)
        job.remove_titles(["2"])
        self.assertEqual(self.read(job)["items"], [])
