"""In-memory comparison jobs, their single worker and bounded result retention."""

from __future__ import annotations

import hmac
import json
import queue
import re
import secrets
import threading
import time
import zlib
from collections.abc import Sequence
from copy import deepcopy
from dataclasses import asdict
from io import BytesIO
from pathlib import Path

from .analysis import WISHLIST_ORDERS
from .batching import BatchPolicy
from .creators import CreatorCatalogService, CreatorSearchService
from .event_log import elapsed_ms, emit, error_metadata, job_context
from .games import GameSearch
from .http_client import NETWORK_ACCESS_MESSAGE, is_network_access_denied
from .job_runner import Cancelled, ComparisonJobRunner, InputError
from .models import ComparisonMethodology
from .request_policy import RequestGate

TERMINAL = {"complete", "partial", "cancelled", "failed"}
RESULT_TTL_SECONDS = 3600


class BusyError(RuntimeError):
    pass


class RetainedRows(Sequence):
    """Keep row order and IDs alongside compressed JSON for cheap title removal."""

    def __init__(self, entries):
        self.entries = tuple(entries)
        self.size = sum(len(app_id.encode()) + len(payload) for app_id, payload in self.entries)

    @classmethod
    def pack(cls, items):
        return cls((item["app_id"], zlib.compress(json.dumps(item, allow_nan=False).encode(), level=1))
                   for item in items)

    def __len__(self):
        return len(self.entries)

    def __getitem__(self, index):
        if isinstance(index, slice):
            return list(RetainedRows(self.entries[index]))
        item = json.loads(zlib.decompress(self.entries[index][1]))
        # Preserve the Python analysis model for internal snapshot callers.
        for field in ("developers", "publishers"):
            if item.get(field) is not None:
                item[field] = tuple(item[field])
        for field in ("comparison", "best_offer_comparison"):
            if item.get(field) and "alternatives" in item[field]:
                item[field]["alternatives"] = tuple(item[field]["alternatives"])
        return item

    def __eq__(self, other):
        if isinstance(other, RetainedRows):
            return self.entries == other.entries
        return list(self) == other

    def response(self, metadata, offset=0):
        """Decode only the requested rows, without rebuilding the Python row graph."""
        body = BytesIO()
        # Replace the closing brace with the final field. All values use json.dumps.
        body.write(json.dumps(metadata, allow_nan=False).encode()[:-1])
        body.write(b', "items": [')
        for index, (_, payload) in enumerate(self.entries[offset:]):
            if index:
                body.write(b", ")
            body.write(zlib.decompress(payload))
        body.write(b"]}")
        return body.getvalue()


class Job:
    """Own state transitions under one lock shared by the worker and request threads."""

    def __init__(self, identifier, config, owner, order, creator_request=None, library=False, offer_basis="game"):
        self.id = secrets.token_urlsafe(24)
        self.token = secrets.token_urlsafe(32)
        self.identifier, self.config, self.owner, self.order = identifier, config, owner, order
        self.creator_request = deepcopy(creator_request)
        self.excluded_app_ids = set()
        self.excluded_catalog_ids = set()
        self.library = library
        self.offer_basis = offer_basis
        self.request_app_ids = None
        self.added_app_ids = ()
        # Private, expiring discovery state; never saved to the shared price cache.
        self.loaded_items = None
        self.creator_membership = {}
        self.catalog_warnings = []
        self.comparison_id = self.id
        self.previous_job_id = None
        self.cancel = threading.Event()
        self.lock = threading.RLock()
        self.updated = time.monotonic()
        self.created = self.updated
        self._revision = 0
        self._row_generation = 0
        self.retained_bytes = 0
        self.data = {"state": "queued", "message": "Queued — waiting for the current comparison.",
                     "profile": identifier, "home": config.home.region, "regions": [r.region for r in config.alternatives], "order": order,
                     "total": 0, "items": [], "rates": [], "warnings": [], "error": None, "offer_basis": offer_basis,
                     "methodology": asdict(ComparisonMethodology())}
        if creator_request:
            self.data.update(profile="", source="creators", creator_request=self.creator_request, catalogs={})
        elif library:
            self.data.update(source="library", order="steam" if order == "priority" else order)

    @property
    def is_terminal(self) -> bool:
        return self.data["state"] in TERMINAL

    def is_expired(self, now: float) -> bool:
        with self.lock:
            return self.is_terminal and now - self.updated >= RESULT_TTL_SECONDS

    def claim(self) -> bool:
        """Only one worker may start a queued job, even if cancellation raced dequeue."""
        with self.lock:
            if self.data["state"] != "queued":
                return False
            if self.previous_job_id:
                message = "Updating comparison currencies…"
            elif self.library:
                message = "Loading owned library…"
            elif self.creator_request:
                message = "Loading catalog products…"
            else:
                message = "Loading public wishlist…"
            self.update(state="loading", message=message)
            return True

    def request_cancel(self) -> str | None:
        """Return the previous state for queue bookkeeping, or None for a repeated request."""
        with self.lock:
            previous = self.data["state"]
            if self.is_terminal or previous == "cancelling":
                return None
            self.cancel.set()
            if previous == "queued":
                self.identifier = ""
                self.mark_cancelled()
            else:
                self.update(state="cancelling", message="Cancelling — waiting for the current request to finish.")
            return previous

    def mark_cancelled(self) -> None:
        self.update(state="cancelled", message="Comparison cancelled.")

    def _mark_changed(self):
        """Publish a mutation while holding the job lock. Reads never extend expiry."""
        self._revision += 1
        self.updated = time.monotonic()

    def update(self, **values):
        with self.lock:
            # Cleanup may still edit retained results, but a worker cannot reopen them.
            if self.is_terminal and "state" in values:
                return
            if self.data["state"] == "cancelling":
                # Preserve genuine failures. Late progress or success must not supersede cancellation.
                if "state" in values and values["state"] not in {"cancelled", "failed"}:
                    raise Cancelled()
                if "state" not in values:
                    values.pop("message", None)
            if "catalogs" in values:
                values["catalogs"] = {key: page for key, page in values["catalogs"].items()
                                      if key not in self.excluded_catalog_ids}
            if values.get("state", self.data["state"]) in TERMINAL:
                result = {**self.data, **values}
                rows = result.pop("items")
                if not isinstance(rows, RetainedRows):
                    rows = RetainedRows.pack(rows)
                self.retained_bytes = rows.size + len(json.dumps({**result, "items": []}, allow_nan=False).encode())
                self.data = {**result, "items": rows}
            else:
                self.data.update(values)
            # Replacing rows (including removal) invalidates all existing offsets.
            # Only append() can extend a prefix without changing its generation.
            if "items" in values:
                self._row_generation += 1
            self._mark_changed()

    def append(self, item):
        with self.lock:
            if self.is_terminal or self.cancel.is_set() or item["app_id"] in self.excluded_app_ids:
                return
            if self.creator_request and "creator_ids" in item:
                item = {**item, "creator_ids": [key for key in item["creator_ids"] if key not in self.excluded_catalog_ids]}
            self.data["items"].append(item)
            noun = "products" if self.creator_request else "games"
            self.data["message"] = f"Checked {len(self.data['items'])} of {self.data['total']} {noun}"
            self._mark_changed()

    def _snapshot(self, offset=0):
        with self.lock:
            result = {**self.data, "rates": list(self.data["rates"]), "warnings": list(self.data["warnings"])}
            if not isinstance(result["items"], RetainedRows):
                result["items"] = result["items"][offset:]
            if "catalogs" in result:
                result["catalogs"] = deepcopy(result["catalogs"])
                result["creator_request"] = deepcopy(result["creator_request"])
            return result

    def snapshot(self):
        result = self._snapshot()
        if isinstance(result["items"], RetainedRows):
            result["items"] = list(result["items"])
        return result

    def response(self):
        return self.poll()[1]

    def poll(self, if_none_match="", cursor="", *, progress_only=False):
        """Capture a validator and its snapshot atomically, before encoding rows."""
        with self.lock:
            tag = f'"{self.id}-{self._revision}"'
            wishlist = not (self.creator_request or self.library)
            incremental = cursor and wishlist and not self.previous_job_id
            progress = progress_only and wishlist and not cursor and not self.is_terminal
            checked = len(self.data["items"])
            offset = 0
            if progress:
                tag = f'"{self.id}-progress-{self._revision}"'
            elif incremental:
                # The validator describes the assembled state, not the bytes of a suffix.
                tag = f'W/"{self.id}-rows-{self._revision}"'
                prefix = f"{self.id}:{self._row_generation}:"
                count = cursor.removeprefix(prefix)
                if cursor.startswith(prefix) and re.fullmatch(r"[0-9]{1,10}", count) and int(count) <= checked:
                    offset = int(count)
                else:
                    # Initial request, missing prefix or stale generation. Send all rows.
                    if_none_match = ""
            if offset == checked or not incremental:
                if if_none_match.strip() == "*" or any(
                    value.strip().removeprefix("W/") == tag.removeprefix("W/")
                    for value in if_none_match.split(",")
                ):
                    return tag, None
            if progress:
                # The browser keeps the displayed result until the replacement finishes.
                return tag, {"state": self.data["state"], "message": self.data["message"],
                             "total": self.data["total"], "checked": checked}
            result = self._snapshot(offset)
            if incremental:
                result["row_cursor"] = {"generation": self._row_generation, "offset": offset, "checked": checked}
        if isinstance(result["items"], RetainedRows):
            rows = result.pop("items")
            return tag, rows.response(result, offset)
        return tag, result

    def remove_titles(self, app_ids):
        """Forget comparison records, retaining only IDs to reject late worker results.

        Undo lives in the browser for seven seconds; this operation is permanent
        and idempotent. Shared regional price observations are not modified.
        """
        with self.lock:
            removed = set(app_ids)
            if len(removed | self.excluded_app_ids) > 10000:
                raise InputError("This comparison supports up to 10,000 removed product IDs.")
            rows = self.data["items"]
            if isinstance(rows, RetainedRows):
                known = {key for key, _ in rows.entries}
                kept = RetainedRows((key, payload) for key, payload in rows.entries if key not in removed)
            else:
                known = {item["app_id"] for item in rows}
                kept = [item for item in rows if item["app_id"] not in removed]
            known.update(item.app_id for item in self.loaded_items or ())
            for page in self.data.get("catalogs", {}).values():
                known.update(item["app_id"] for item in page["products"])
                page["products"] = [item for item in page["products"] if item["app_id"] not in removed]
            count = len((removed - self.excluded_app_ids) & known)
            self.excluded_app_ids.update(removed)
            if self.loaded_items is not None:
                self.loaded_items = tuple(item for item in self.loaded_items if item.app_id not in removed)
            for app_id in removed:
                self.creator_membership.pop(app_id, None)
            if self.request_app_ids is not None:
                self.request_app_ids = tuple(value for value in self.request_app_ids if value not in removed)
            self.added_app_ids = tuple(value for value in self.added_app_ids if value not in removed)
            if self.creator_request and "app_ids" in self.creator_request:
                self.creator_request["app_ids"] = [app_id for app_id in self.creator_request["app_ids"] if app_id not in removed]
                for key, ids in self.creator_request.get("catalog_memberships", {}).items():
                    self.creator_request["catalog_memberships"][key] = [app_id for app_id in ids if app_id not in removed]
            total = max(0, self.data["total"] - count)
            noun = "products" if self.creator_request else "games"
            # A cleanup retry or an exclusion ahead of the worker leaves delivered rows intact.
            changes = {"items": kept} if len(kept) != len(rows) else {}
            self.update(total=total, message=f"Checked {len(kept)} of {total} {noun}.", **changes)

    def remove_catalogs(self, catalog_ids, orphan_app_ids=()):
        """Drop private catalog state and exclusive products, preserving shared titles."""
        with self.lock:
            removed = set(catalog_ids)
            if len(removed | self.excluded_catalog_ids) > 1000:
                raise InputError("This comparison supports up to 1,000 removed catalogs.")
            memberships = deepcopy(self.creator_membership)
            for key, page in self.data.get("catalogs", {}).items():
                for product in page["products"]:
                    memberships.setdefault(product["app_id"], []).append(key)
            for key, ids in self.creator_request.get("catalog_memberships", {}).items():
                for app_id in ids:
                    memberships.setdefault(app_id, []).append(key)
            excluded = self.excluded_catalog_ids | removed
            retained = {app_id: list(dict.fromkeys(key for key in keys if key not in excluded))
                        for app_id, keys in memberships.items()}
            orphaned = {app_id for app_id, keys in retained.items() if not keys}
            orphaned.update(app_id for app_id in orphan_app_ids if not retained.get(app_id))
            if len(orphaned | self.excluded_app_ids) > 10000:
                raise InputError("This comparison supports up to 10,000 removed product IDs.")
            self.excluded_catalog_ids.update(removed)
            self.creator_membership = {app_id: keys for app_id, keys in retained.items() if keys}
            for key in removed:
                self.data.get("catalogs", {}).pop(key, None)
                self.creator_request.get("catalog_memberships", {}).pop(key, None)
            rows = self.data["items"]
            revised = ({**item, "creator_ids": [key for key in item["creator_ids"] if key not in excluded]}
                       if "creator_ids" in item else item for item in rows)
            self.data["items"] = RetainedRows.pack(revised) if isinstance(rows, RetainedRows) else list(revised)
            if self.creator_request.get("creator_id") in excluded:
                self.creator_request.clear()
                self.creator_request.update(mode="products", app_ids=[item.app_id for item in self.loaded_items or () if item.app_id not in orphaned])
            self.remove_titles(orphaned)

    def check_cancelled(self):
        if self.cancel.is_set():
            raise Cancelled()


class JobQueue(queue.Queue):
    def discard(self, job):
        """Remove waiting work under the same mutex as Queue.get()."""
        with self.not_full:
            try:
                self.queue.remove(job)
            except ValueError:
                return  # Already dequeued. The worker owns task_done().
            self.not_full.notify()
        self.task_done()


class JobManager:
    """Own job admission, queue accounting and retention. Acquire manager lock before job lock."""

    def __init__(self, data_directory, *, api_key="", max_jobs=20, max_games=1000,
                 runner=None, start_worker=True, batch_policy=BatchPolicy(),
                 max_completed_jobs=100, completed_bytes=64 * 1024 * 1024):
        self.max_jobs = max_jobs
        self.max_completed_jobs = max_completed_jobs
        self.completed_bytes = completed_bytes
        self.jobs = {}
        self.lock = threading.Lock()
        self.queue = JobQueue(maxsize=max_jobs)
        self.gate = RequestGate(1.5)
        self.catalogs = CreatorCatalogService(time.monotonic)
        self.creator_search = CreatorSearchService(time.monotonic)
        self.game_search = GameSearch(time.monotonic)
        self.runner = runner if runner is not None else ComparisonJobRunner(
            data_directory=Path(data_directory), api_key=api_key, max_games=max_games,
            batch_policy=batch_policy, gate=self.gate, catalogs=self.catalogs,
            creator_search=self.creator_search,
        )
        self.thread = None
        if start_worker:
            self.thread = threading.Thread(target=self._work, daemon=True, name="wishlist-worker")
            self.thread.start()

    def submit(self, identifier, config, owner, order="priority", creator_request=None, library=False,
               *, source_job=None, excluded_app_ids=(), app_ids=None, added_app_ids=(), offer_basis="game"):
        if order not in WISHLIST_ORDERS:
            raise ValueError(f"Unsupported wishlist order: {order!r}")
        if offer_basis not in ("game", "best"):
            raise ValueError("Invalid primary offer")
        with self.lock:
            self._prune_completed(time.monotonic())
            if source_job is not None:
                if self.jobs.get(source_job.id) is not source_job:
                    raise InputError("This comparison is unavailable or has expired.")
                if source_job.data["state"] not in {"complete", "partial"} or source_job.loaded_items is None:
                    raise BusyError("Wait for the comparison to finish before changing currencies.")
                if any(job.comparison_id == source_job.comparison_id and not job.is_terminal
                       for job in self.jobs.values()):
                    raise BusyError("A currency change is already running for this comparison.")
                identifier = source_job.data["profile"]
                order, creator_request, library = source_job.order, source_job.creator_request, source_job.library
                offer_basis = source_job.offer_basis
            if any(job.owner == owner and not job.is_terminal for job in self.jobs.values()):
                raise BusyError("A comparison is already running from this connection. Wait for it or cancel it first.")
            if sum(not job.is_terminal for job in self.jobs.values()) >= self.max_jobs or self.queue.full():
                raise BusyError("The comparison service is busy. Please try again later.")
            job = Job(identifier, config, owner, order, creator_request, library, offer_basis)
            job.request_app_ids = tuple(app_ids) if app_ids is not None else None
            job.added_app_ids = tuple(added_app_ids)
            if source_job is None:
                job.excluded_app_ids.update(excluded_app_ids)
            else:
                with source_job.lock:
                    job.request_app_ids = source_job.request_app_ids
                    job.added_app_ids = source_job.added_app_ids
                    job.loaded_items = source_job.loaded_items
                    if excluded_app_ids:
                        # Currency jobs reuse this selection directly. Filter only the child
                        # and avoid retaining the browser's entire removal history.
                        excluded = set(excluded_app_ids)
                        job.loaded_items = tuple(item for item in job.loaded_items if item.app_id not in excluded)
                        if job.request_app_ids is not None:
                            job.request_app_ids = tuple(key for key in job.request_app_ids if key not in excluded)
                        job.added_app_ids = tuple(key for key in job.added_app_ids if key not in excluded)
                    job.creator_membership = deepcopy(source_job.creator_membership)
                    job.catalog_warnings = list(source_job.catalog_warnings)
                    job.excluded_app_ids.update(source_job.excluded_app_ids)
                    job.excluded_catalog_ids.update(source_job.excluded_catalog_ids)
                    if creator_request:
                        job.data["catalogs"] = deepcopy(source_job.data["catalogs"])
                job.comparison_id = source_job.comparison_id
                job.previous_job_id = source_job.id
                job.data.update(previous_job_id=source_job.id, total=len(job.loaded_items),
                                message="Queued — updating comparison currencies.")
            self.jobs[job.id] = job
            emit("job_queued", job_id=job.id)
            self.queue.put_nowait(job)
            return job

    def _prune_completed(self, now):
        """Retention never consumes active-work capacity. Caller holds manager lock."""
        total = count = 0
        completed = sorted((job for job in self.jobs.values() if job.is_terminal),
                           key=lambda job: job.updated, reverse=True)
        for job in completed:
            size = job.retained_bytes
            if job.is_expired(now) or count >= self.max_completed_jobs or total + size > self.completed_bytes:
                self.jobs.pop(job.id, None)
                continue
            count += 1
            total += size

    def change_currencies(self, source_job, config, owner, *, excluded_app_ids=()):
        """Reuse the completed selection in its original order, minus local wishlist exclusions."""
        return self.submit("", config, owner, source_job=source_job, excluded_app_ids=excluded_app_ids)

    def get(self, job_id, token):
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token) or not hmac.compare_digest(job.token, token):
                return None
            if job.is_expired(time.monotonic()):
                del self.jobs[job_id]
                return None
            return job

    def cancel_job(self, job):
        with self.lock:
            state = job.request_cancel()
            if state is None:
                return
            if state == "queued":
                self.queue.discard(job)
                self._prune_completed(time.monotonic())
        emit("job_cancel_requested", job_id=job.id)
        if state == "queued":
            emit("job_finished", job_id=job.id, state="cancelled", duration_ms=0,
                 total=job.data["total"], checked=0)

    def _work(self):
        while True:
            try:
                job = self.queue.get(timeout=60)
            except queue.Empty:
                with self.lock:
                    self._prune_completed(time.monotonic())
                continue
            try:
                self.execute(job)
            finally:
                self.queue.task_done()
                del job

    def execute(self, job):
        if not job.claim():
            return
        with job_context(job.id):
            started = time.monotonic()
            diagnostic = {}
            emit("job_started", queue_wait_ms=(started - job.created) * 1000)
            try:
                job.check_cancelled()
                self.runner(job)
                job.check_cancelled()
            except Cancelled:
                job.mark_cancelled()
            except Exception as exc:
                diagnostic = error_metadata(exc)
                if is_network_access_denied(exc):
                    job.update(state="failed", error=NETWORK_ACCESS_MESSAGE,
                               error_code="network_access_denied", message="Server network access blocked.")
                else:
                    # Never return exception strings, URLs, API keys, or local paths.
                    job.update(state="failed", error="Could not complete the comparison. Steam or the exchange-rate service may be unavailable. Try again shortly.",
                               message="Comparison could not be completed.")
            finally:
                result = job.data
                if result["state"] == "failed":
                    diagnostic.setdefault("category", result.get("error_code") or "comparison_failed")
                emit("job_failed" if result["state"] == "failed" else "job_finished",
                     state=result["state"], duration_ms=elapsed_ms(started), total=result["total"],
                     checked=len(result["items"]), **diagnostic)
                job.identifier = ""  # Attribution remains only in the private, expiring result.
                with self.lock:
                    self._prune_completed(time.monotonic())
