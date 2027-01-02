"""SQLite persistence for prices and exchange rates."""

from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from threading import local
from typing import Iterator, Literal, NamedTuple, overload

from .cache_policy import Lifetime, listing_policy, price_lifetime
from .models import (
    DiscountEvidence, ExchangeRate, GameMetadata, PurchaseOffer, PriceStatus, QuoteEvidence,
    RegionalPriceResult, StorePrice,
)
from .storefront_evidence import CreatorCredit, FreeWeekend, ListingEvidence, OfferEvidence


@dataclass(frozen=True)
class PriceCacheEntry:
    result: RegionalPriceResult
    fetched_at: float
    claim_ends: int | None = None
    sale_ends: int | None = None
    conflict: bool = False

    @property
    def lifetime(self) -> Lifetime:
        return price_lifetime(self.result, conflict=self.conflict, claim=self.claim_ends is not None)

    def expired(self, now: float) -> bool:
        return ((self.claim_ends is not None and now >= self.claim_ends)
                or (self.sale_ends is not None and now >= self.sale_ends))


class BrowseCacheEntry[P, E](NamedTuple):
    payload: P
    fetched_at: float
    evidence: E | None
    claim_ends: int | None


def _encode(value: QuoteEvidence | ListingEvidence | OfferEvidence | None) -> str | None:
    return json.dumps(asdict(value), allow_nan=False, separators=(",", ":")) if value is not None else None


def _decode[T: (QuoteEvidence, ListingEvidence, OfferEvidence)](raw: str | None, model: type[T]) -> T | None:
    """Only reconstruct known records. Older cache entries have no raw evidence."""
    if raw is None:
        return None
    try:
        fields = json.loads(raw)
        if not isinstance(fields, dict):
            return None
        if fields.get("discount") is not None:
            fields["discount"] = DiscountEvidence(**fields["discount"])
        if fields.get("free_weekend") is not None:
            fields["free_weekend"] = FreeWeekend(**fields["free_weekend"])
        if fields.get("dlc_parent_app_ids") is not None:
            fields["dlc_parent_app_ids"] = tuple(fields["dlc_parent_app_ids"])
        for key in ("developer_credits", "publisher_credits"):
            if fields.get(key) is not None:
                fields[key] = tuple(CreatorCredit(**credit) for credit in fields[key])
        return model(**fields)
    except (TypeError, ValueError):
        return None


@dataclass(frozen=True)
class ExchangeRateCacheEntry:
    currency: str
    rate: float
    fetched_at: float
    effective_date: str | None = None
    source: str = "NBP table A (mid)"


class SQLiteCache:
    """Small atomic cache that also serves as an analysis checkpoint."""

    def __init__(
        self,
        database_path: Path,
        *,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._database_path = database_path
        self._clock = clock
        self._connections = local()
        database_path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self._database_path, timeout=10.0)
        connection.row_factory = sqlite3.Row
        return connection

    @contextmanager
    def connection_scope(self) -> Iterator[None]:
        """Reuse one connection per cache instance and thread.

        The outermost scope owns the connection and closes it on every exit.
        Nested scopes borrow it. Each cache operation still commits or rolls
        back independently, so a later failure preserves earlier writes.
        Outside a scope, each operation opens and closes its own connection.
        """
        if getattr(self._connections, "connection", None) is not None:
            yield
            return
        connection = self._connect()
        self._connections.connection = connection
        try:
            yield
        finally:
            self._connections.connection = None
            connection.close()

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        scoped = getattr(self._connections, "connection", None)
        connection = scoped if scoped is not None else self._connect()
        try:
            with connection:
                yield connection
        finally:
            if scoped is None:
                connection.close()

    def _initialize(self) -> None:
        with self._connection() as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            table = connection.execute(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
                ("regional_prices",),
            ).fetchone()
            if table is not None and "'missing'" in table["sql"]:
                self._migrate_legacy_price_table(connection)
            self._create_price_table(connection)
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS exchange_rates (
                    currency TEXT PRIMARY KEY,
                    rate_to_pln REAL NOT NULL,
                    fetched_at REAL NOT NULL
                )
                """
            )
            columns = {row["name"] for row in connection.execute("PRAGMA table_info(exchange_rates)")}
            if "effective_date" not in columns:
                connection.execute("ALTER TABLE exchange_rates ADD COLUMN effective_date TEXT")
            if "source" not in columns:
                connection.execute("ALTER TABLE exchange_rates ADD COLUMN source TEXT NOT NULL DEFAULT 'NBP table A (mid)'")
            connection.execute("""CREATE TABLE IF NOT EXISTS exchange_rate_tables (
                table_name TEXT PRIMARY KEY CHECK(table_name IN ('A', 'B')),
                fetched_at REAL NOT NULL)""")
            price_columns = {row["name"] for row in connection.execute("PRAGMA table_info(regional_prices)")}
            for name, kind in (("base_amount", "REAL"), ("discount_percent", "INTEGER"), ("is_free", "INTEGER"), ("developers", "TEXT"), ("publishers", "TEXT"), ("discount_calculated", "INTEGER")):
                if name not in price_columns:
                    connection.execute(f"ALTER TABLE regional_prices ADD COLUMN {name} {kind}")
            connection.execute("""CREATE TABLE IF NOT EXISTS batch_observations (
                kind TEXT NOT NULL, app_id TEXT NOT NULL, region TEXT NOT NULL,
                payload TEXT NOT NULL, fetched_at REAL NOT NULL,
                PRIMARY KEY(kind, app_id, region))""")
            for table in ("regional_prices", "batch_observations"):
                columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})")}
                for name, kind in (("evidence", "TEXT"), ("claim_ends", "INTEGER")):
                    if name not in columns:
                        connection.execute(f"ALTER TABLE {table} ADD COLUMN {name} {kind}")
            for name in ("sale_ends", "conflict"):
                if name not in price_columns:
                    connection.execute(f"ALTER TABLE regional_prices ADD COLUMN {name} INTEGER")
            # Index the existing observation rather than copying a relationship
            # with a separate lifetime. Invalid legacy JSON has no usable link.
            connection.execute("""CREATE INDEX IF NOT EXISTS listing_parents ON batch_observations
                (region, json_extract(evidence, '$.parent_app_id'))
                WHERE kind='metadata' AND json_valid(evidence)""")
            connection.execute("PRAGMA user_version = 11")

    @staticmethod
    def _create_price_table(connection: sqlite3.Connection) -> None:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS regional_prices (
                app_id TEXT NOT NULL,
                region TEXT NOT NULL,
                currency TEXT NOT NULL,
                amount REAL,
                game_name TEXT,
                status TEXT NOT NULL CHECK(status IN (
                    'available', 'no_regional_price', 'app_unavailable'
                )),
                detail TEXT,
                fetched_at REAL NOT NULL,
                PRIMARY KEY (app_id, region)
            )
            """
        )

    def _migrate_legacy_price_table(self, connection: sqlite3.Connection) -> None:
        connection.execute(
            "ALTER TABLE regional_prices RENAME TO regional_prices_legacy"
        )
        self._create_price_table(connection)
        connection.execute(
            """
            INSERT INTO regional_prices (
                app_id, region, currency, amount, game_name, status, detail, fetched_at
            )
            SELECT
                app_id,
                region,
                currency,
                amount,
                game_name,
                CASE status
                    WHEN 'available' THEN 'available'
                    ELSE 'no_regional_price'
                END,
                NULL,
                fetched_at
            FROM regional_prices_legacy
            """
        )
        connection.execute("DROP TABLE regional_prices_legacy")

    def get_price(
        self,
        app_id: str,
        region: str,
        expected_currency: str,
    ) -> PriceCacheEntry | None:
        with self._connection() as connection:
            row = connection.execute(
                """
                SELECT currency, amount, game_name, status, detail, fetched_at, base_amount, discount_percent, is_free, developers, publishers, discount_calculated, evidence, claim_ends, sale_ends, conflict
                FROM regional_prices
                WHERE app_id = ? AND region = ?
                """,
                (str(app_id), region.lower()),
            ).fetchone()
        if row is None or row["currency"] != expected_currency.upper():
            return None

        try:
            status = PriceStatus(row["status"])
        except ValueError:
            return None
        if status is PriceStatus.AVAILABLE:
            if row["amount"] is None:
                return None
            result = RegionalPriceResult.available(
                StorePrice(region.lower(), row["currency"], float(row["amount"]),
                           row["base_amount"], row["discount_percent"],
                           discount_calculated=bool(row["discount_calculated"]) or (row["discount_calculated"] is None and row["discount_percent"] is not None and not float(row["discount_percent"]).is_integer())),
                row["game_name"],
            )
        elif status is PriceStatus.NO_REGIONAL_PRICE:
            result = RegionalPriceResult.no_regional_price(
                row["game_name"],
                row["detail"],
            )
        else:
            result = RegionalPriceResult.app_unavailable(row["detail"])
        return PriceCacheEntry(
            replace(result, quote=_decode(row["evidence"], QuoteEvidence),
                    is_free=None if row["is_free"] is None else bool(row["is_free"]),
                    developers=None if row["developers"] is None else tuple(json.loads(row["developers"])),
                    publishers=None if row["publishers"] is None else tuple(json.loads(row["publishers"]))),
            float(row["fetched_at"]), row["claim_ends"], row["sale_ends"], bool(row["conflict"]),
        )

    def put_price(
        self,
        app_id: str,
        region: str,
        expected_currency: str,
        result: RegionalPriceResult,
    ) -> float:
        """Return the exact timestamp stored with this observation."""
        currency = (
            result.price.currency if result.price is not None else expected_currency.upper()
        )
        amount = result.price.amount if result.price is not None else None
        with self._connection() as connection:
            fetched_at = self._clock()
            connection.execute(
                """
                INSERT INTO regional_prices (
                    app_id, region, currency, amount, game_name, status, detail, fetched_at, base_amount, discount_percent, is_free, developers, publishers, discount_calculated, evidence, claim_ends
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    (SELECT claim_ends FROM batch_observations
                     WHERE kind = 'offer' AND app_id = ? AND region = ? AND claim_ends > ?))
                ON CONFLICT(app_id, region) DO UPDATE SET
                    currency = excluded.currency,
                    amount = excluded.amount,
                    base_amount = excluded.base_amount,
                    discount_percent = excluded.discount_percent,
                    discount_calculated = excluded.discount_calculated,
                    evidence = excluded.evidence,
                    claim_ends = excluded.claim_ends,
                    sale_ends = NULL,
                    conflict = NULL,
                    is_free = excluded.is_free,
                    developers = excluded.developers,
                    publishers = excluded.publishers,
                    game_name = excluded.game_name,
                    status = excluded.status,
                    detail = excluded.detail,
                    fetched_at = excluded.fetched_at
                """,
                (
                    str(app_id),
                    region.lower(),
                    currency.upper(),
                    amount,
                    result.game_name,
                    result.status.value,
                    result.detail,
                    fetched_at,
                    result.price.base_amount if result.price else None,
                    result.price.discount_percent if result.price else None,
                    result.is_free,
                    None if result.developers is None else json.dumps(result.developers),
                    None if result.publishers is None else json.dumps(result.publishers),
                    result.price.discount_calculated if result.price else None,
                    _encode(result.quote), str(app_id), region.lower(), fetched_at,
                ),
            )
        return fetched_at

    def limit_price(self, app_id: str, region: str, fetched_at: float,
                    sale_ends: int | None, conflict: bool) -> None:
        """Only shorten the observed quote. Never modify a concurrent replacement."""
        with self._connection() as connection:
            connection.execute("""
                UPDATE regional_prices SET
                    sale_ends = CASE WHEN sale_ends IS NULL OR sale_ends > ? THEN ? ELSE sale_ends END,
                    conflict = COALESCE(conflict, 0) OR ?
                WHERE app_id = ? AND region = ? AND fetched_at = ?
                """, (sale_ends, sale_ends, conflict, app_id, region.lower(), fetched_at))

    def get_exchange_rate(self, currency: str) -> ExchangeRateCacheEntry | None:
        with self._connection() as connection:
            row = connection.execute(
                """
                SELECT rate_to_pln, fetched_at, effective_date, source
                FROM exchange_rates
                WHERE currency = ?
                """,
                (currency.upper(),),
            ).fetchone()
        if row is None:
            return None
        return ExchangeRateCacheEntry(
            currency.upper(),
            float(row["rate_to_pln"]),
            float(row["fetched_at"]),
            row["effective_date"],
            row["source"],
        )

    def put_exchange_rate(self, currency: str, rate: float, effective_date: str | None = None,
                          *, source: str = "NBP table A (mid)") -> None:
        with self._connection() as connection:
            self._put_exchange_rate(connection, currency, rate, effective_date, source, self._clock())

    @staticmethod
    def _put_exchange_rate(connection: sqlite3.Connection, currency: str, rate: float,
                           effective_date: str | None, source: str, fetched_at: float) -> None:
        connection.execute("""
            INSERT INTO exchange_rates (currency, rate_to_pln, fetched_at, effective_date, source)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(currency) DO UPDATE SET
                rate_to_pln = excluded.rate_to_pln,
                effective_date = excluded.effective_date,
                fetched_at = excluded.fetched_at,
                source = excluded.source
            """, (currency.upper(), rate, fetched_at, effective_date, source))

    def get_exchange_rate_table_fetched_at(self, table: str) -> float | None:
        with self._connection() as connection:
            row = connection.execute(
                "SELECT fetched_at FROM exchange_rate_tables WHERE table_name = ?", (table,)
            ).fetchone()
        return float(row["fetched_at"]) if row else None

    def put_exchange_rate_table(self, table: str, rates: dict[str, ExchangeRate]) -> None:
        """Commit a validated complete table and its freshness marker atomically."""
        if table not in {"A", "B"} or not rates or any(
            key != rate.currency or rate.source != f"NBP table {table} (mid)"
            or rate.effective_date is None or rate.cache_status != "live"
            for key, rate in rates.items()
        ):
            raise ValueError("Expected a complete live NBP table")
        fetched_at = self._clock()
        with self._connection() as connection:
            for rate in rates.values():
                self._put_exchange_rate(connection, rate.currency, rate.rate_to_pln,
                                        rate.effective_date, rate.source, fetched_at)
            connection.execute("""
                INSERT INTO exchange_rate_tables (table_name, fetched_at) VALUES (?, ?)
                ON CONFLICT(table_name) DO UPDATE SET fetched_at = excluded.fetched_at
                """, (table, fetched_at))

    def child_listings(self, parents: set[str], country: str, now: float) -> dict[str, ListingEvidence]:
        """Fresh StoreBrowse links only, including observations from other jobs."""
        children: dict[str, ListingEvidence] = {}
        # Baseline ordering can prepare the whole selection before windowing.
        ids = sorted(map(int, parents))
        with self._connection() as connection:
            for start in range(0, len(ids), 500):
                batch = ids[start:start + 500]
                placeholders = ",".join("?" for _ in batch)
                rows = connection.execute(f"""
                    SELECT app_id, evidence, fetched_at, claim_ends FROM batch_observations
                    WHERE kind='metadata' AND json_valid(evidence) AND region=?
                    AND json_extract(evidence, '$.parent_app_id') IN ({placeholders})
                """, (country, *batch))
                for row in rows:
                    app_id, fetched = row["app_id"], row["fetched_at"]
                    listing = _decode(row["evidence"], ListingEvidence)
                    if (not listing or not 1 <= len(app_id) <= 10 or not app_id.isascii()
                            or not app_id.isdigit() or not 0 < int(app_id) < 2**32):
                        continue
                    policy, end = listing_policy(listing, app_id, fetched)
                    if (policy.reusable(fetched, now) and (end is None or now < end)
                            and (row["claim_ends"] is None or now < row["claim_ends"])):
                        children[app_id] = listing
        return children

    @overload
    def get_observation(self, kind: Literal["metadata"], app_id: str, region: str) -> BrowseCacheEntry[GameMetadata, ListingEvidence] | None: ...

    @overload
    def get_observation(self, kind: Literal["offer"], app_id: str, region: str) -> BrowseCacheEntry[PurchaseOffer, OfferEvidence] | None: ...

    def get_observation(self, kind: str, app_id: str, region: str) -> BrowseCacheEntry[GameMetadata, ListingEvidence] | BrowseCacheEntry[PurchaseOffer, OfferEvidence] | None:
        with self._connection() as connection:
            row = connection.execute(
                "SELECT payload, fetched_at, evidence, claim_ends FROM batch_observations WHERE kind=? AND app_id=? AND region=?",
                (kind, str(app_id), region.lower())).fetchone()
        if row is None:
            return None
        payload = json.loads(row["payload"])
        if kind == "metadata":
            return BrowseCacheEntry(payload, row["fetched_at"], _decode(row["evidence"], ListingEvidence), row["claim_ends"])
        return BrowseCacheEntry(payload, row["fetched_at"], _decode(row["evidence"], OfferEvidence), row["claim_ends"])

    @overload
    def put_observation(self, kind: Literal["metadata"], app_id: str, region: str, payload: GameMetadata,
                        evidence: ListingEvidence | None = None, claim_ends: int | None = None) -> float: ...

    @overload
    def put_observation(self, kind: Literal["offer"], app_id: str, region: str, payload: PurchaseOffer,
                        evidence: OfferEvidence | None = None, claim_ends: int | None = None) -> float: ...

    def put_observation(self, kind: str, app_id: str, region: str, payload: GameMetadata | PurchaseOffer,
                        evidence: ListingEvidence | OfferEvidence | None = None, claim_ends: int | None = None) -> float:
        with self._connection() as connection:
            fetched_at = self._clock()
            connection.execute("""INSERT INTO batch_observations
                (kind, app_id, region, payload, fetched_at, evidence, claim_ends) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(kind, app_id, region) DO UPDATE SET
                payload=excluded.payload, fetched_at=excluded.fetched_at,
                evidence=excluded.evidence, claim_ends=excluded.claim_ends""",
                (kind, str(app_id), region.lower(), json.dumps(payload, allow_nan=False), fetched_at,
                 _encode(evidence), claim_ends))
            if kind == "offer" and claim_ends is not None:
                # Bind the deadline to the conflicting quote without renewing its age.
                connection.execute("""UPDATE regional_prices SET claim_ends=?
                    WHERE app_id=? AND region=? AND fetched_at < ?
                    AND (claim_ends IS NULL OR claim_ends > ?)""",
                    (claim_ends, str(app_id), region.lower(), claim_ends, claim_ends))
        return fetched_at
