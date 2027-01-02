"""In-memory comparison jobs, their single worker and bounded result retention."""

import hmac
import json
import queue
import re
import secrets
import threading
import time
import zlib
from collections.abc import Callable, Generator, Iterable, Iterator, Sequence
from copy import copy, deepcopy
from dataclasses import asdict
from pathlib import Path
from typing import Any, Literal, NotRequired, TypedDict, Unpack, cast, overload

from . import results
from .analysis import WISHLIST_ORDERS
from .batching import BatchPolicy
from .configuration import ComparisonConfig
from .creators import CatalogPage, CreatorCatalogService, CreatorSearchService
from .discovery import DiscoveryRequest, DiscoveryResult
from .event_log import elapsed_ms, emit, error_metadata, job_context
from .games import GameSearch
from .job_runner import Cancelled, ComparisonJobRunner
from .models import ComparisonMethodology, WishlistItem
from .request_policy import RequestGate
from .validation import CreatorRequest, InputError

type JobState = Literal["queued", "loading", "running", "cancelling", "cancelled", "complete", "partial", "failed"]

TERMINAL = {"complete", "partial", "cancelled", "failed"}
RESULT_TTL_SECONDS = 3600
SESSION_BUSY = "A comparison is already running in this browser. Wait for it to finish or cancel it in its original tab."


class BusyError(RuntimeError):
    pass


class RetainedRows(Sequence[results.ComparisonRow]):
    """Keep row order and IDs alongside compressed JSON for cheap title removal."""

    def __init__(self, entries: Iterable[tuple[str, bytes]]) -> None:
        self.entries = tuple(entries)
        self._expired_ids: frozenset[str] = frozenset()
        self._as_of = 0
        self.size = sum(len(app_id.encode()) + len(payload) for app_id, payload in self.entries)

    @classmethod
    def pack(cls, items: Iterable[results.ComparisonRow]) -> RetainedRows:
        return cls((item["app_id"], zlib.compress(json.dumps(item, allow_nan=False).encode(), level=1))
                   for item in items)

    def as_of(self, deadline: int, expired_ids: frozenset[str]) -> RetainedRows:
        # Keep decompression outside the job lock even on a deadline transition.
        view = copy(self)
        view._as_of, view._expired_ids = deadline, expired_ids
        return view

    def __len__(self) -> int:
        return len(self.entries)

    @overload
    def __getitem__(self, index: int) -> results.ComparisonRow: ...

    @overload
    def __getitem__(self, index: slice) -> list[results.ComparisonRow]: ...

    def __getitem__(self, index: int | slice) -> results.ComparisonRow | list[results.ComparisonRow]:
        if isinstance(index, slice):
            return list(RetainedRows(self.entries[index]).as_of(self._as_of, self._expired_ids))
        item = json.loads(zlib.decompress(self.entries[index][1]))
        # Preserve the Python analysis model for internal snapshot callers.
        for field in ("developers", "publishers"):
            if item.get(field) is not None:
                item[field] = tuple(item[field])
        for comparison in (item.get("comparison"), item.get("best_offer_comparison")):
            if comparison and "alternatives" in comparison:
                comparison["alternatives"] = tuple(comparison["alternatives"])
        row = cast(results.ComparisonRow, item)
        return results.expire_promotions(row, self._as_of) if row["app_id"] in self._expired_ids else row

    def __eq__(self, other: object) -> bool:
        if isinstance(other, RetainedRows):
            return self.entries == other.entries
        return list(self) == other

    def json_rows(self, offset: int = 0) -> Iterator[bytes]:
        """Yield stored JSON without reconstructing the Python row graph."""
        for index in range(offset, len(self.entries)):
            app_id, payload = self.entries[index]
            if app_id in self._expired_ids:
                yield json.dumps(self[index], allow_nan=False).encode()
            else:
                yield zlib.decompress(payload)


type Rows = list[results.ComparisonRow] | RetainedRows


class JobUpdate(TypedDict, total=False, closed=True):
    state: JobState
    message: str
    error: str | None
    error_code: str
    items: Rows
    total: int
    catalogs: dict[str, CatalogPage]
    rates: list[results.RateRow]
    warnings: list[str]


class JobProgress(TypedDict):
    state: JobState
    message: str
    total: int
    checked: int


class JobData(TypedDict):
    state: JobState
    message: str
    profile: str
    home: str
    regions: list[str]
    order: str
    total: int
    items: Rows
    rates: list[results.RateRow]
    warnings: list[str]
    error: str | None
    offer_basis: str
    methodology: dict[str, Any]
    error_code: NotRequired[str]
    source: NotRequired[Literal["creators", "library"]]
    creator_request: NotRequired[CreatorRequest]
    catalogs: NotRequired[dict[str, CatalogPage]]
    previous_job_id: NotRequired[str]
    row_cursor: NotRequired[dict[str, int]]


class Job:
    """Own state transitions under one lock shared by the worker and request threads."""

    def __init__(self, identifier: str, config: ComparisonConfig, owner: str, order: str,
                 creator_request: CreatorRequest | None = None, library: bool = False,
                 offer_basis: str = "game") -> None:
        self.id = secrets.token_urlsafe(24)
        self.token = secrets.token_urlsafe(32)
        self.identifier, self.config, self.owner, self.order = identifier, config, owner, order
        self.creator_request = deepcopy(creator_request)
        self.excluded_app_ids: set[str] = set()
        self.excluded_catalog_ids: set[str] = set()
        self.library = library
        self.offer_basis = offer_basis
        self.request_app_ids: tuple[str, ...] | None = None
        self.added_app_ids: tuple[str, ...] = ()
        # Private, expiring discovery state; never saved to the shared price cache.
        self.loaded_items: tuple[WishlistItem, ...] | None = None
        self.creator_membership: dict[str, list[str]] = {}
        self.catalog_warnings: list[str] = []
        self.comparison_id = self.id
        self.previous_job_id: str | None = None
        self.cancel = threading.Event()
        self.lock = threading.RLock()
        self.updated = time.monotonic()
        self.created = self.updated
        self._revision = 0
        self._row_generation = 0
        self._deadlines: dict[int, set[str]] = {}
        self._expired_ids: frozenset[str] = frozenset()
        self._expired_through = 0
        self.retained_bytes = 0
        self.data: JobData = {
            "state": "queued", "message": "Queued — waiting for the current comparison.",
            "profile": identifier, "home": config.home.region,
            "regions": [r.region for r in config.alternatives], "order": order,
            "total": 0, "items": [], "rates": [], "warnings": [], "error": None,
            "offer_basis": offer_basis, "methodology": asdict(ComparisonMethodology()),
        }
        if self.creator_request:
            self.data.update({"profile": "", "source": "creators", "creator_request": self.creator_request, "catalogs": {}})
        elif library:
            self.data.update({"source": "library", "order": "steam" if order == "priority" else order})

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

    def request_cancel(self) -> JobState | None:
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

    def _mark_changed(self) -> None:
        """Publish a mutation while holding the job lock. Reads never extend expiry."""
        self._revision += 1
        self.updated = time.monotonic()

    def update(self, **values: Unpack[JobUpdate]) -> None:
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
                result: JobData = {**self.data, **values}
                rows = result["items"]
                if not isinstance(rows, RetainedRows):
                    rows = RetainedRows.pack(rows)
                self.retained_bytes = rows.size + len(json.dumps({**result, "items": []}, allow_nan=False).encode())
                result["items"] = rows
                self.data = result
            else:
                self.data.update({**values})
            # Replacing rows (including removal) invalidates all existing offsets.
            # Only append() can extend a prefix without changing its generation.
            if "items" in values:
                self._row_generation += 1
            self._mark_changed()

    def advance_deadlines(self) -> None:
        """Invalidate stale prefixes and validators without extending job retention.

        Called under the job lock before capturing a snapshot or matching a validator.
        """
        if not self._deadlines:
            return
        now = time.time()
        due = [end for end in self._deadlines if end <= now]
        if due:
            self._expired_through = max(self._expired_through, max(due))
            self._expired_ids = self._expired_ids.union(*(self._deadlines.pop(end) for end in due))
            self._row_generation += 1
            self._revision += 1

    def append(self, item: results.ComparisonRow) -> None:
        with self.lock:
            if self.is_terminal or self.cancel.is_set() or item["app_id"] in self.excluded_app_ids:
                return
            if self.creator_request and "creator_ids" in item:
                item = {**item, "creator_ids": [key for key in item["creator_ids"] if key not in self.excluded_catalog_ids]}
            rows = self.data["items"]
            assert isinstance(rows, list)
            rows.append(item)
            for deadlines in (item.get("claim_deadlines"), item.get("price_deadlines"),
                              item.get("offer_deadlines"), item.get("play_deadlines")):
                for end in (deadlines or {}).values():
                    self._deadlines.setdefault(end, set()).add(item["app_id"])
            noun = "products" if self.creator_request else "games"
            self.data["message"] = f"Checked {len(self.data['items'])} of {self.data['total']} {noun}"
            self._mark_changed()

    @property
    def revision(self) -> int:
        return self._revision

    @property
    def row_generation(self) -> int:
        return self._row_generation

    @property
    def is_wishlist(self) -> bool:
        return not (self.creator_request or self.library)

    @property
    def checked(self) -> int:
        return len(self.data["items"])

    def progress(self) -> JobProgress:
        with self.lock:
            return {"state": self.data["state"], "message": self.data["message"],
                    "total": self.data["total"], "checked": self.checked}

    def capture(self, offset: int = 0) -> JobData:
        """Copy active rows from offset. Immutable retained rows support deferred slicing."""
        with self.lock:
            result: JobData = {**self.data, "rates": list(self.data["rates"]), "warnings": list(self.data["warnings"])}
            rows = result["items"]
            if isinstance(rows, RetainedRows):
                if self._expired_ids:
                    result["items"] = rows.as_of(self._expired_through, self._expired_ids)
            else:
                suffix = rows[offset:]
                result["items"] = ([results.expire_promotions(row, self._expired_through) for row in suffix]
                                   if self._expired_ids else suffix)
            if "catalogs" in result:
                result["catalogs"] = deepcopy(result["catalogs"])
                result["creator_request"] = deepcopy(result["creator_request"])
            return result

    def snapshot(self) -> JobData:
        with self.lock:
            self.advance_deadlines()
            result = self.capture()
        if isinstance(result["items"], RetainedRows):
            result["items"] = list(result["items"])
        return result

    def discovery_request(self) -> DiscoveryRequest:
        with self.lock:
            previous = None
            if self.previous_job_id is not None:
                assert self.loaded_items is not None
                previous = DiscoveryResult(
                    self.loaded_items, deepcopy(self.creator_membership), warnings=tuple(self.catalog_warnings),
                )
            return DiscoveryRequest(
                identifier=self.identifier, home=self.config.home.region, order=self.order,
                previous=previous, app_ids=self.request_app_ids, added_app_ids=self.added_app_ids,
                creator_request=deepcopy(self.creator_request), library=self.library,
            )

    def currency_copy(self, config: ComparisonConfig, owner: str, excluded_app_ids: Iterable[str]) -> Job:
        """Snapshot a finished selection and filter local exclusions only on the new job."""
        with self.lock:
            child = Job(self.data["profile"], config, owner, self.order, self.creator_request,
                        self.library, self.offer_basis)
            excluded = set(excluded_app_ids)
            assert self.loaded_items is not None
            source = DiscoveryResult(
                self.loaded_items, self.creator_membership, deepcopy(self.data.get("catalogs", {})),
                tuple(self.catalog_warnings),
            )
            selected = source.filtered(excluded, set())
            child.loaded_items = selected.items
            child.creator_membership = selected.memberships
            child.catalog_warnings = list(selected.warnings)
            if self.creator_request:
                child.data["catalogs"] = selected.catalogs
            if self.request_app_ids is not None:
                child.request_app_ids = tuple(key for key in self.request_app_ids if key not in excluded)
            child.added_app_ids = tuple(key for key in self.added_app_ids if key not in excluded)
            child.excluded_app_ids.update(self.excluded_app_ids)
            child.excluded_catalog_ids.update(self.excluded_catalog_ids)
            child.comparison_id = self.comparison_id
            child.previous_job_id = self.id
            child.data.update({"previous_job_id": self.id, "total": len(selected.items),
                               "message": "Queued — updating comparison currencies."})
            return child

    def publish_selection(self, discovered: DiscoveryResult) -> DiscoveryResult:
        """Reconcile removals made during discovery before publishing any catalog or title."""
        with self.lock:
            if not discovered.items and self.previous_job_id is not None:
                self.update(state="complete", message="No loaded products to compare.")
                return discovered
            if not discovered.items and self.library:
                self.loaded_items = ()
                self.update(state="complete", message="Steam returned an empty library. Free-to-play games are excluded.")
                return discovered
            self.remove_titles(discovered.orphaned(self.excluded_catalog_ids))
            selected = discovered.filtered(self.excluded_app_ids, self.excluded_catalog_ids)
            self.loaded_items = selected.items
            self.creator_membership = selected.memberships
            self.catalog_warnings = list(selected.warnings)
            if self.creator_request and self.previous_job_id is None:
                self.update(catalogs=selected.catalogs)
            self.update(total=len(selected.items))
            if not selected.items:
                if self.excluded_app_ids:
                    self.update(state="complete", message="All titles have been removed from this comparison.")
                elif self.creator_request:
                    self.update(state="complete", warnings=list(selected.warnings),
                                message="No individual products found on this catalog page. Try Load more if available, or check the exact name.")
                else:
                    self.update(state="complete", message="No loaded products to compare.")
            return selected

    def finish_comparison(self, *, partial: bool) -> None:
        """Freeze emitted order for currency changes using only rows still present."""
        with self.lock:
            self.check_cancelled()
            rows = self.data["items"]
            assert self.loaded_items is not None
            originals = {item.app_id: item for item in self.loaded_items}
            self.loaded_items = tuple(originals[row["app_id"]] for row in rows)
            warning = results.offer_warning(rows)
            if warning:
                self.update(warnings=[*self.data["warnings"], warning])
            self.update(**results.completion(len(rows), catalog=bool(self.creator_request), partial=partial))

    def remove_titles(self, app_ids: Iterable[str]) -> None:
        """Forget comparison records, retaining only IDs to reject late worker results.

        Undo lives in the browser for seven seconds; this operation is permanent
        and idempotent. Shared regional price observations are not modified.
        """
        with self.lock:
            removed = set(app_ids)
            if len(removed | self.excluded_app_ids) > 10000:
                raise InputError("This comparison supports up to 10,000 removed product IDs.")
            rows = self.data["items"]
            kept: Rows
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
            if self.creator_request and self.creator_request["mode"] == "products":
                self.creator_request["app_ids"] = [app_id for app_id in self.creator_request["app_ids"] if app_id not in removed]
                for key, ids in self.creator_request.get("catalog_memberships", {}).items():
                    self.creator_request["catalog_memberships"][key] = [app_id for app_id in ids if app_id not in removed]
            total = max(0, self.data["total"] - count)
            noun = "products" if self.creator_request else "games"
            # A cleanup retry or an exclusion ahead of the worker leaves delivered rows intact.
            changes: JobUpdate = {"items": kept} if len(kept) != len(rows) else {}
            changes["total"] = total
            changes["message"] = f"Checked {len(kept)} of {total} {noun}."
            self.update(**changes)

    def remove_catalogs(self, catalog_ids: Iterable[str], orphan_app_ids: Iterable[str] = ()) -> None:
        """Drop private catalog state and exclusive products, preserving shared titles."""
        with self.lock:
            assert self.creator_request is not None
            removed = set(catalog_ids)
            if len(removed | self.excluded_catalog_ids) > 1000:
                raise InputError("This comparison supports up to 1,000 removed catalogs.")
            memberships = deepcopy(self.creator_membership)
            for key, page in self.data.get("catalogs", {}).items():
                for product in page["products"]:
                    memberships.setdefault(product["app_id"], []).append(key)
            requested = (self.creator_request.get("catalog_memberships", {})
                         if self.creator_request["mode"] == "products" else {})
            for key, ids in requested.items():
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
                requested.pop(key, None)
            rows = self.data["items"]
            revised: Iterator[results.ComparisonRow] = (
                {**item, "creator_ids": [key for key in item["creator_ids"] if key not in excluded]}
                if "creator_ids" in item else item for item in rows
            )
            self.data["items"] = RetainedRows.pack(revised) if isinstance(rows, RetainedRows) else list(revised)
            if self.creator_request["mode"] == "catalog" and self.creator_request["creator_id"] in excluded:
                self.creator_request = {
                    "mode": "products",
                    "app_ids": [item.app_id for item in self.loaded_items or () if item.app_id not in orphaned],
                }
                self.data["creator_request"] = self.creator_request
            self.remove_titles(orphaned)

    def check_cancelled(self) -> None:
        if self.cancel.is_set():
            raise Cancelled()


class JobQueue(queue.Queue[Job]):
    def discard(self, job: Job) -> None:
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

    def __init__(self, data_directory: str | Path, *, api_key: str = "", max_jobs: int = 20,
                 max_games: int = 1000, runner: Callable[[Job], Generator[None] | None] | None = None,
                 start_worker: bool = True, batch_policy: BatchPolicy = BatchPolicy(),
                 max_completed_jobs: int = 100, completed_bytes: int = 64 * 1024 * 1024) -> None:
        self.max_jobs = max_jobs
        self.max_completed_jobs = max_completed_jobs
        self.completed_bytes = completed_bytes
        self.jobs: dict[str, Job] = {}
        self.lock = threading.Lock()
        self.queue = JobQueue(maxsize=max_jobs)
        self._paused: dict[Job, Generator[None]] = {}
        self.gate = RequestGate(1.5)
        self.catalogs = CreatorCatalogService(time.monotonic)
        self.creator_search = CreatorSearchService(time.monotonic)
        self.game_search = GameSearch(time.monotonic)
        self.runner = runner if runner is not None else ComparisonJobRunner(
            data_directory=Path(data_directory), api_key=api_key, max_games=max_games,
            batch_policy=batch_policy, gate=self.gate, catalogs=self.catalogs,
            creator_search=self.creator_search, game_search=self.game_search, has_waiters=lambda: not self.queue.empty(),
        )
        self.thread: threading.Thread | None = None
        if start_worker:
            self.thread = threading.Thread(target=self._work, daemon=True, name="wishlist-worker")
            self.thread.start()

    def submit(self, identifier: str, config: ComparisonConfig, owner: str, order: str = "priority",
               creator_request: CreatorRequest | None = None, library: bool = False, *,
               source_job: Job | None = None, excluded_app_ids: Iterable[str] = (),
               app_ids: Iterable[str] | None = None, added_app_ids: Iterable[str] = (),
               offer_basis: str = "game") -> Job:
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
            if any(job.owner == owner and not job.is_terminal for job in self.jobs.values()):
                raise BusyError(SESSION_BUSY)
            if sum(not job.is_terminal for job in self.jobs.values()) >= self.max_jobs or self.queue.full():
                raise BusyError("The comparison service is busy. Please try again later.")
            if source_job is not None:
                job = source_job.currency_copy(config, owner, excluded_app_ids)
            else:
                job = Job(identifier, config, owner, order, creator_request, library, offer_basis)
                job.request_app_ids = tuple(app_ids) if app_ids is not None else None
                job.added_app_ids = tuple(added_app_ids)
                job.excluded_app_ids.update(excluded_app_ids)
            self.jobs[job.id] = job
            emit("job_queued", job_id=job.id)
            self.queue.put_nowait(job)
            return job

    def _prune_completed(self, now: float) -> None:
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

    def change_currencies(self, source_job: Job, config: ComparisonConfig, owner: str, *,
                          excluded_app_ids: Iterable[str] = ()) -> Job:
        """Reuse the completed selection in its original order, minus local wishlist exclusions."""
        return self.submit("", config, owner, source_job=source_job, excluded_app_ids=excluded_app_ids)

    def get(self, job_id: str, token: str) -> Job | None:
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token) or not hmac.compare_digest(job.token, token):
                return None
            if job.is_expired(time.monotonic()):
                del self.jobs[job_id]
                return None
            return job

    def cancel_job(self, job: Job) -> None:
        with self.lock:
            state = job.request_cancel()
            if state is None:
                return
            paused = self._paused.pop(job, None)
            if state == "queued" or paused is not None:
                self.queue.discard(job)
                self._prune_completed(time.monotonic())
        emit("job_cancel_requested", job_id=job.id)
        if paused is not None:
            # The worker cannot resume a detached continuation, even if it just dequeued it.
            with job_context(job.id):
                paused.close()
        elif state == "queued":
            emit("job_finished", job_id=job.id, state="cancelled", duration_ms=0,
                 total=job.data["total"], checked=0)

    def _work(self) -> None:
        while True:
            try:
                job = self.queue.get(timeout=60)
            except queue.Empty:
                with self.lock:
                    self._prune_completed(time.monotonic())
                continue
            try:
                self._run_turn(job)
            finally:
                self.queue.task_done()
                del job

    def _run_turn(self, job: Job) -> None:
        with self.lock:
            work = self._paused.pop(job, None)
        if work is None:
            work = self._run_job(job)
        with job_context(job.id):
            for _ in work:
                with self.lock:
                    if not job.cancel.is_set() and not self.queue.empty():
                        # The active job already counts toward max_jobs, so its slot is free.
                        self.queue.put_nowait(job)
                        self._paused[job] = work
                        return

    def execute(self, job: Job) -> None:
        """Run synchronously to completion for callers outside the queue worker."""
        with job_context(job.id):
            for _ in self._run_job(job):
                pass

    def _run_job(self, job: Job) -> Generator[None]:
        if not job.claim():
            return
        started = time.monotonic()
        diagnostic = {}
        emit("job_started", queue_wait_ms=(started - job.created) * 1000)
        try:
            job.check_cancelled()
            work = self.runner(job)
            if work is not None:
                yield from work
            job.check_cancelled()
        except (Cancelled, GeneratorExit):
            job.mark_cancelled()
        except Exception as exc:
            diagnostic = error_metadata(exc)
            job.update(**results.worker_failure(exc))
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
