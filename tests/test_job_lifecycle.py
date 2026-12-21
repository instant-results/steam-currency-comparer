"""Job scheduling and retention without WSGI, upstream services or a worker thread."""

import tempfile
import unittest
from unittest.mock import Mock, patch

from steam_price_polisher.configuration import ComparisonConfig
from steam_price_polisher.job_runner import InputError
from steam_price_polisher.jobs import BusyError, JobManager


class JobLifecycleTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.runner = Mock()
        self.manager = JobManager(directory.name, runner=self.runner, start_worker=False, max_jobs=2)

    def submit(self, owner):
        return self.manager.submit("example", ComparisonConfig(), owner)

    def run_next(self):
        job = self.manager.queue.get_nowait()
        try:
            self.manager.execute(job)
        finally:
            self.manager.queue.task_done()
        return job

    def test_fifo_runner_claims_each_job_once_and_releases_owner_on_completion(self):
        claimed = []

        def finish(job):
            claimed.append((job.owner, job.snapshot()["state"]))
            job.update(state="running", total=1)
            job.append({"app_id": "10"})
            job.update(state="complete")

        self.runner.side_effect = finish
        first = self.submit("first")
        self.assertEqual(first.snapshot()["state"], "queued")
        with self.assertRaises(BusyError):
            self.submit("first")
        second = self.submit("second")
        self.assertIs(self.run_next(), first)
        self.manager.execute(first)
        retry = self.submit("first")
        self.assertIs(self.run_next(), second)
        self.assertIs(self.run_next(), retry)
        self.assertEqual(claimed, [("first", "loading"), ("second", "loading"), ("first", "loading")])
        self.assertEqual(first.snapshot()["state"], "complete")
        self.assertEqual(first.snapshot()["items"], [{"app_id": "10"}])
        self.assertEqual(self.manager.queue.unfinished_tasks, 0)

    def test_runner_exception_preserves_progress_and_allows_retry(self):
        def fail(job):
            job.update(state="running", total=2)
            job.append({"app_id": "10"})
            raise RuntimeError("private detail")

        self.runner.side_effect = fail
        job = self.submit("owner")
        self.run_next()
        result = job.snapshot()
        self.assertEqual(result["state"], "failed")
        self.assertNotIn("private detail", str(result))
        self.assertEqual(result["items"], [{"app_id": "10"}])
        self.assertEqual(job.identifier, "")
        self.assertIs(self.manager.get(job.id, job.token), job)
        self.assertIsNot(self.submit("owner"), job)

    def test_cancellation_during_running_preserves_checked_rows_and_stops_runner(self):
        states = []

        def compare(job):
            job.update(state="running", total=2)
            job.append({"app_id": "10"})
            self.manager.cancel_job(job)
            states.append(job.snapshot()["state"])
            job.check_cancelled()
            job.append({"app_id": "20"})

        self.runner.side_effect = compare
        job = self.submit("owner")
        self.run_next()
        self.assertEqual(states, ["cancelling"])
        self.assertEqual(job.snapshot()["state"], "cancelled")
        self.assertEqual(job.snapshot()["items"], [{"app_id": "10"}])
        self.assertIsNot(self.submit("owner"), job)

    def test_partial_result_expires_one_hour_after_completion_even_when_read(self):
        self.runner.side_effect = lambda job: job.update(state="partial")
        with patch("steam_price_polisher.jobs.time.monotonic", return_value=100) as clock:
            job = self.submit("owner")
            clock.return_value = 200
            self.run_next()
            clock.return_value = 3799
            self.assertIs(self.manager.get(job.id, job.token), job)
            self.assertEqual(job.snapshot()["state"], "partial")
            clock.return_value = 3800
            self.assertIsNone(self.manager.get(job.id, job.token))

    def test_expiry_applies_to_currency_sources_only_after_they_finish(self):
        with patch("steam_price_polisher.jobs.time.monotonic", return_value=100) as clock:
            source = self.submit("owner")
            clock.return_value = 3700
            with self.assertRaises(BusyError):
                self.manager.change_currencies(source, ComparisonConfig(), "other")
            self.assertIs(self.manager.get(source.id, source.token), source)
            source.loaded_items = ()
            self.runner.side_effect = lambda job: job.update(state="complete")
            self.run_next()
            clock.return_value = 7300
            with self.assertRaises(InputError):
                self.manager.change_currencies(source, ComparisonConfig(), "other")
            self.assertNotIn(source.id, self.manager.jobs)

    def test_late_runner_updates_cannot_replace_cancellation(self):
        for state in ("running", "complete", "partial"):
            with self.subTest(state=state):
                observed = []

                def compare(job):
                    self.manager.cancel_job(job)
                    try:
                        job.append({"app_id": "10"})
                        job.update(state=state)
                    finally:
                        observed.append(job.snapshot()["state"])

                self.runner.side_effect = compare
                job = self.submit("owner")
                self.run_next()
                self.assertEqual(observed, ["cancelling"])
                self.assertEqual(job.snapshot()["state"], "cancelled")
                self.assertEqual(job.snapshot()["items"], [])

    def test_finished_job_cannot_be_reopened_by_a_late_state_update(self):
        self.runner.side_effect = lambda job: job.update(state="complete")
        job = self.submit("owner")
        self.run_next()
        finished = job.snapshot()
        job.update(state="running", message="Late progress")
        self.assertEqual(job.snapshot(), finished)

    def test_runner_failure_during_cancellation_remains_a_failure(self):
        def fail(job):
            self.manager.cancel_job(job)
            raise RuntimeError("private detail")

        self.runner.side_effect = fail
        job = self.submit("owner")
        self.run_next()
        self.assertEqual(job.snapshot()["state"], "failed")
        self.assertNotIn("private detail", str(job.snapshot()))
