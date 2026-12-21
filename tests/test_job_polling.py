"""Job polling contracts independent of the WSGI routes and worker."""

import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from steam_price_polisher.configuration import ComparisonConfig
from steam_price_polisher.job_polling import poll_job
from steam_price_polisher.jobs import Job, RetainedRows


class JobPollingTests(unittest.TestCase):
    def setUp(self):
        self.job = Job("example", ComparisonConfig(), "owner", "priority")

    def test_validators_are_specific_to_the_requested_representation(self):
        job = self.job
        full, _ = poll_job(job)
        progress, _ = poll_job(job, full, progress_only=True)
        rows, _ = poll_job(job, progress, cursor="start")
        self.assertEqual(full, f'"{job.id}-0"')
        self.assertEqual(progress, f'"{job.id}-progress-0"')
        self.assertEqual(rows, f'W/"{job.id}-rows-0"')
        cursor = f"{job.id}:0:0"
        with patch.object(job, "capture", side_effect=AssertionError("unexpected snapshot")):
            self.assertEqual(poll_job(job, "W/" + full), (full, None))
            self.assertEqual(poll_job(job, progress, progress_only=True), (progress, None))
            self.assertEqual(poll_job(job, rows.removeprefix("W/"), cursor), (rows, None))

    def test_wildcard_cannot_hide_a_restart_or_missing_rows(self):
        job = self.job
        cursor = f"{job.id}:0:0"
        for stale in ("start", f"{job.id}:1:0", f"{job.id}:0:1"):
            _, snapshot = poll_job(job, "*", stale)
            self.assertEqual(snapshot["row_cursor"], {"generation": 0, "offset": 0, "checked": 0})
        self.assertIsNone(poll_job(job, "*", cursor)[1])
        job.append({"app_id": "10"})
        _, snapshot = poll_job(job, "*", cursor)
        self.assertEqual(snapshot["items"], [{"app_id": "10"}])

    def test_removal_during_encoding_preserves_the_captured_tag_and_rows(self):
        job = self.job
        job.append({"app_id": "10"})
        job.append({"app_id": "20"})
        job.update(state="complete", total=2)
        cursor = f"{job.id}:0:1"
        expected = poll_job(job, cursor=cursor)
        original = RetainedRows.json_rows

        with ThreadPoolExecutor(max_workers=1) as pool:
            def remove_before_decode(rows, offset):
                # Cleanup must acquire the job lock while this response is still encoding.
                pool.submit(job.remove_titles, ["20"]).result(timeout=5)
                return original(rows, offset)

            with patch.object(RetainedRows, "json_rows", remove_before_decode):
                self.assertEqual(poll_job(job, cursor=cursor), expected)

        tag, body = poll_job(job, expected[0], cursor)
        self.assertNotEqual(tag, expected[0])
        snapshot = json.loads(body)
        self.assertEqual(snapshot["row_cursor"], {"generation": 1, "offset": 0, "checked": 1})
        self.assertEqual(snapshot["items"], [{"app_id": "10"}])
