"""HTTP validators, wishlist cursors and response encoding for authorized jobs."""

from __future__ import annotations

import json
import re
from io import BytesIO

from .jobs import Job, JobData, JobProgress, RetainedRows


def _matches(if_none_match: str, tag: str) -> bool:
    expected = tag.removeprefix("W/")
    return if_none_match.strip() == "*" or any(
        value.strip().removeprefix("W/") == expected for value in if_none_match.split(",")
    )


def _cursor_offset(cursor: str, job_id: str, generation: int, checked: int) -> int | None:
    prefix = f"{job_id}:{generation}:"
    if not cursor.startswith(prefix):
        return None
    count = cursor[len(prefix):]
    if not re.fullmatch(r"[0-9]{1,10}", count):
        return None
    offset = int(count)
    return offset if offset <= checked else None


def _encode_retained(snapshot: JobData, offset: int) -> bytes:
    """Append only the requested JSON rows to the captured metadata."""
    rows = snapshot["items"]
    assert isinstance(rows, RetainedRows)
    metadata = {k: v for k, v in snapshot.items() if k != "items"}
    body = BytesIO()
    body.write(json.dumps(metadata, allow_nan=False).encode()[:-1])
    body.write(b', "items": [')
    for index, payload in enumerate(rows.json_rows(offset)):
        if index:
            body.write(b", ")
        body.write(payload)
    body.write(b"]}")
    return body.getvalue()


def poll_job(job: Job, if_none_match: str = "", cursor: str = "", *,
             progress_only: bool = False) -> tuple[str, JobData | JobProgress | bytes | None]:
    """Capture a tag and matching payload together. None means HTTP 304."""
    with job.lock:
        job.advance_deadlines()
        incremental = bool(cursor) and job.is_wishlist and not job.previous_job_id
        progress = progress_only and not cursor and job.is_wishlist and not job.is_terminal
        offset = 0
        can_revalidate = True
        if incremental:
            # The weak tag describes the assembled result, not a particular suffix.
            tag = f'W/"{job.id}-rows-{job.revision}"'
            start = _cursor_offset(cursor, job.id, job.row_generation, job.checked)
            # A stale prefix must restart, even for an empty job or a wildcard validator.
            can_revalidate = start == job.checked
            offset = start or 0
        elif progress:
            tag = f'"{job.id}-progress-{job.revision}"'
        else:
            tag = f'"{job.id}-{job.revision}"'

        if can_revalidate and _matches(if_none_match, tag):
            return tag, None
        if progress:
            return tag, job.progress()
        snapshot = job.capture(offset)
        if incremental:
            snapshot["row_cursor"] = {"generation": job.row_generation, "offset": offset, "checked": job.checked}

    # A concurrent removal replaces retained rows without changing the captured rows.
    if isinstance(snapshot["items"], RetainedRows):
        return tag, _encode_retained(snapshot, offset)
    return tag, snapshot
