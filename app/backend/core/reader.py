"""THE gold read choke point: Lakebase serving → SQL warehouse → shipped snapshot.

Reads never raise for data problems — the worst case is the snapshot tier (possibly empty) with
``degraded_reason`` saying why each better tier could not answer.

* Lakebase  ``"<serving_schema>"."<table>"`` (gold tables with ``serve: true`` — SNAPSHOT synced tables)
* warehouse ``catalog.schema.table`` (Statement Execution, named parameters)
* snapshot  ``app/backend/data/snapshot/<table>.json``

Failure handling: a transient failure (connection, timeout, warehouse error) counts towards that tier's circuit
breaker (2 failures → open 30 s); a provisioning gap (table/schema missing ``42P01``/``3F000``, permission
``42501``, warehouse ``TABLE_OR_VIEW_NOT_FOUND``, tier not configured) falls through for that call only, so a
synced table that does not exist yet never takes the store down for the others.

Results are TTL-cached (``EIT_CACHE_TTL_S``). ``EIT_FORCE_TIER`` / ``force_tier()`` / ``tier_override()`` pin
the tier for dev and tests. Every tier is projected onto the contract columns and coerced to the same primitive
types (dates ``YYYY-MM-DD``), so callers never care where a row came from.
"""
from __future__ import annotations

import contextvars
import datetime as dt
import logging
import re
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Callable, Iterator, Literal

from backend.core import catalog
from backend.core.breakers import BREAKERS
from backend.core.config import TIER_NAMES, get_settings
from backend.core.errors import NOT_PROVISIONED_SQLSTATES, AppError, sqlstate_of
from backend.core.jsonutil import clean, coerce, iso_ts
from backend.data import snapshot

log = logging.getLogger("eit.reader")

Source = Literal["lakebase", "warehouse", "synthetic"]
RANK: dict[str, int] = {"lakebase": 0, "warehouse": 1, "synthetic": 2}


@dataclass
class ReadResult:
    rows: list[dict]
    source: Source
    as_of: str | None
    degraded_reason: str | None
    table: str | None = None
    home: Source = "lakebase"           # best tier this read could have come from

    @property
    def degraded(self) -> bool:
        return RANK[self.source] > RANK[self.home]


class _Skip(Exception):
    """A tier cannot answer this read (not applicable) — fall through without counting a failure."""


# --------------------------------------------------------------------------------------------- tier pinning

_forced: str | None = None
_override: contextvars.ContextVar[str | None] = contextvars.ContextVar("eit_tier_override", default=None)


def force_tier(tier: str | None) -> None:
    """Pin the tier process-wide (tests). ``None`` restores the configured behaviour."""
    global _forced
    if tier is not None and tier not in TIER_NAMES:
        raise ValueError(f"unknown tier {tier!r}")
    _forced = tier
    invalidate()


@contextmanager
def tier_override(tier: str | None) -> Iterator[None]:
    """Pin the tier for the current context only (used to recompute a failed live view from the snapshot)."""
    token = _override.set(tier)
    try:
        yield
    finally:
        _override.reset(token)


def pinned_tier() -> str | None:
    return _override.get() or _forced or get_settings().force_tier


def _plan(lakebase_possible: bool) -> tuple[list[str], list[str]]:
    """→ (tiers to try in order, reasons for tiers skipped up front)."""
    pin = pinned_tier()
    s = get_settings()
    notes: list[str] = []
    if pin == "synthetic":
        return ["synthetic"], ["tier pinned to synthetic (EIT_FORCE_TIER)"]
    order: list[str] = []
    if lakebase_possible and pin in (None, "lakebase"):
        if s.lakebase_project:
            order.append("lakebase")
        else:
            notes.append("lakebase: EIT_LAKEBASE_PROJECT not configured")
    elif lakebase_possible and pin == "warehouse":
        notes.append("lakebase: tier pinned to warehouse")
    if pin != "lakebase" or not lakebase_possible:
        if s.warehouse_id and s.catalog:
            order.append("warehouse")
        else:
            notes.append("warehouse: EIT_WAREHOUSE_ID / EIT_CATALOG not configured")
    order.append("synthetic")
    return order, notes


# --------------------------------------------------------------------------------------------- cache

_cache: dict[tuple, tuple[float, ReadResult]] = {}
_cache_lock = threading.Lock()


def invalidate(prefix: str | None = None) -> None:
    """Drop cached results (all, or those of tables starting with ``prefix``)."""
    with _cache_lock:
        for key in [k for k in _cache if prefix is None or str(k[0]).startswith(prefix)]:
            _cache.pop(key, None)


def _copy(r: ReadResult) -> ReadResult:
    return ReadResult([dict(x) for x in r.rows], r.source, r.as_of, r.degraded_reason, r.table, r.home)


def _cached(key: tuple, build: Callable[[], ReadResult]) -> ReadResult:
    ttl = get_settings().cache_ttl_s
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
    if hit and now - hit[0] < ttl:
        return _copy(hit[1])
    result = build()
    if ttl > 0:
        with _cache_lock:
            _cache[key] = (now, result)
            if len(_cache) > 500:
                for k in sorted(_cache, key=lambda k: _cache[k][0])[:125]:
                    _cache.pop(k, None)
    return _copy(result)


# --------------------------------------------------------------------------------------------- query model

_ORDER_RE = re.compile(r"^\s*([a-z_][a-z0-9_]*)\s*(asc|desc)?\s*$", re.IGNORECASE)


def _parse_order(spec: catalog.TableSpec, order_by: str | None) -> list[tuple[str, bool]]:
    if not order_by:
        return []
    out = []
    for part in order_by.split(","):
        m = _ORDER_RE.match(part)
        if not m or not spec.has(m.group(1).lower()):
            raise ValueError(f"invalid order_by {order_by!r} for {spec.name}")
        out.append((m.group(1).lower(), (m.group(2) or "asc").lower() == "desc"))
    return out


@dataclass
class _Query:
    spec: catalog.TableSpec
    where: dict[str, Any] = field(default_factory=dict)
    order: list[tuple[str, bool]] = field(default_factory=list)
    limit: int | None = None

    def key(self) -> tuple:
        w = tuple(sorted((k, tuple(v) if isinstance(v, (list, tuple, set)) else v) for k, v in self.where.items()))
        return (w, tuple(self.order), self.limit)

    def _param(self, col: str, value: Any) -> Any:
        t = self.spec.columns[col]
        v = coerce(value, t)
        return v if v is not None else str(value)

    def pg_where(self, params: dict[str, Any]):
        from psycopg import sql

        parts = []
        for i, (col, val) in enumerate(self.where.items()):
            ident = sql.Identifier(col)
            if val is None:
                parts.append(sql.SQL("{} IS NULL").format(ident))
            elif isinstance(val, (list, tuple, set)):
                params[f"w{i}"] = [self._param(col, v) for v in val]
                parts.append(sql.SQL("{} = ANY({})").format(ident, sql.Placeholder(f"w{i}")))
            else:
                params[f"w{i}"] = self._param(col, val)
                parts.append(sql.SQL("{} = {}").format(ident, sql.Placeholder(f"w{i}")))
        return sql.SQL(" AND ").join(parts) if parts else None

    def uc_where(self, params: dict[str, Any]) -> str:
        parts: list[str] = []
        for i, (col, val) in enumerate(self.where.items()):
            if val is None:
                parts.append(f"`{col}` IS NULL")
            elif isinstance(val, (list, tuple, set)):
                vals = list(val)
                if not vals:
                    parts.append("FALSE")
                    continue
                names = []
                for j, v in enumerate(vals):
                    params[f"w{i}_{j}"] = self._param(col, v)
                    names.append(f":w{i}_{j}")
                parts.append(f"`{col}` IN ({', '.join(names)})")
            else:
                params[f"w{i}"] = self._param(col, val)
                parts.append(f"`{col}` = :w{i}")
        return " AND ".join(parts)

    def matches(self, row: dict) -> bool:
        for col, val in self.where.items():
            got = row.get(col)
            t = self.spec.columns[col]
            if val is None:
                if got is not None:
                    return False
            elif isinstance(val, (list, tuple, set)):
                if got not in {coerce(v, t) for v in val}:
                    return False
            elif got != coerce(val, t):
                return False
        return True


def _sort(rows: list[dict], order: list[tuple[str, bool]]) -> list[dict]:
    """Stable multi-key sort with NULLS LAST in both directions (the SQL tiers use the same rule)."""
    for col, desc in reversed(order):
        present = [r for r in rows if r.get(col) is not None]
        nulls = [r for r in rows if r.get(col) is None]
        present.sort(key=lambda r: r[col], reverse=desc)
        rows = present + nulls
    return rows


def _project(rows: list[dict], spec: catalog.TableSpec) -> list[dict]:
    return [{c: coerce(r.get(c), t) for c, t in spec.columns.items()} for r in rows]


# --------------------------------------------------------------------------------------------- tier executors

def _lakebase_rows(q: _Query) -> list[dict]:
    from psycopg import sql

    from backend.core import lakebase

    s = get_settings()
    params: dict[str, Any] = {}
    stmt = sql.SQL("SELECT * FROM {}.{}").format(sql.Identifier(s.serving_schema), sql.Identifier(q.spec.name))
    where = q.pg_where(params)
    if where is not None:
        stmt = stmt + sql.SQL(" WHERE ") + where
    if q.order:
        stmt = stmt + sql.SQL(" ORDER BY ") + sql.SQL(", ").join(
            sql.SQL("{} " + ("DESC" if d else "ASC") + " NULLS LAST").format(sql.Identifier(c)) for c, d in q.order)
    if q.limit:
        stmt = stmt + sql.SQL(f" LIMIT {int(q.limit)}")
    with lakebase.connection(s.lakebase_branch) as conn:
        return lakebase.fetch_all(conn, stmt, params or None)


def _warehouse_rows(q: _Query) -> list[dict]:
    from backend.core import warehouse

    s = get_settings()
    params: dict[str, Any] = {}
    stmt = f"SELECT * FROM {s.uc_table(q.spec.name)}"
    where = q.uc_where(params)
    if where:
        stmt += f" WHERE {where}"
    if q.order:
        stmt += " ORDER BY " + ", ".join(f"`{c}` {'DESC' if d else 'ASC'} NULLS LAST" for c, d in q.order)
    if q.limit:
        stmt += f" LIMIT {int(q.limit)}"
    return warehouse.query(stmt, params or None)


_snap_norm: dict[str, tuple[int, list[dict]]] = {}
_snap_lock = threading.Lock()


def snapshot_rows(table: str) -> list[dict]:
    """All snapshot rows of a table, projected + coerced to the contract (cached per loaded file)."""
    raw = snapshot.load(table)
    with _snap_lock:
        hit = _snap_norm.get(table)
        if hit and hit[0] == id(raw):
            return hit[1]
    rows = _project(raw, catalog.spec(table))
    with _snap_lock:
        _snap_norm[table] = (id(raw), rows)
    return rows


def _snapshot_select(q: _Query) -> list[dict]:
    rows = [r for r in snapshot_rows(q.spec.name) if q.matches(r)]
    rows = _sort(rows, q.order) if q.order else rows
    return rows[: q.limit] if q.limit else rows


def _is_missing(exc: BaseException) -> bool:
    if sqlstate_of(exc) in NOT_PROVISIONED_SQLSTATES:
        return True
    if isinstance(exc, AppError) and exc.code in ("not_configured", "not_provisioned"):
        return True
    return getattr(exc, "kind", None) in ("not_found", "permission", "not_configured")


def _describe(exc: BaseException) -> str:
    state = sqlstate_of(exc)
    kind = getattr(exc, "kind", None)
    tag = f" [{state}]" if state else (f" [{kind}]" if kind else "")
    text = getattr(exc, "detail", None) or str(exc)
    return f"{type(exc).__name__}{tag}: {' '.join(str(text).split())[:180]}"


def _run_tiers(name: str, plan: list[str], notes: list[str], home: Source,
               run: dict[str, Callable[[], list[dict]]]) -> ReadResult:
    reasons = list(notes)
    for tier in plan:
        if tier == "synthetic":
            try:
                rows = run["synthetic"]()
            except Exception as exc:  # noqa: BLE001 — the last tier must still answer
                log.exception("snapshot read failed for %s", name)
                reasons.append(f"synthetic: {_describe(exc)}")
                rows = []
            if not rows and not snapshot.available(name):
                reasons.append(f"no snapshot shipped for {name}")
            return ReadResult(rows, "synthetic", snapshot.table_as_of(name) or snapshot.as_of(),
                              "; ".join(reasons) or None, name, home)
        breaker = BREAKERS[tier]
        if breaker.is_open():
            reasons.append(f"{tier}: circuit open after repeated failures ({breaker.last_error or 'unavailable'})")
            continue
        try:
            rows = run[tier]()
        except Exception as exc:  # noqa: BLE001 — a failing tier means the next one answers
            why = _describe(exc)
            if _is_missing(exc) or isinstance(exc, _Skip):
                log.info("tier %s cannot serve %s: %s", tier, name, why)
            else:
                if not getattr(exc, "breaker_counted", False):
                    breaker.fail(why)
                log.warning("tier %s failed for %s: %s", tier, name, why)
            reasons.append(f"{tier}: {why}")
            continue
        breaker.ok()
        return ReadResult(rows, tier, iso_ts(dt.datetime.now(dt.timezone.utc)),  # type: ignore[arg-type]
                          "; ".join(reasons) or None, name, home)
    return ReadResult([], "synthetic", snapshot.as_of(), "; ".join(reasons) or "no tier available", name, home)


# --------------------------------------------------------------------------------------------- public API

def read_table(table: str, where: dict[str, Any] | None = None, order_by: str | None = None,
               limit: int | None = None) -> ReadResult:
    """Read one gold table through the tiers. ``where``: ``{column: value | [values] | None}``;
    ``order_by``: ``"col [asc|desc], …"`` (NULLS LAST). Unknown tables / columns are programming errors."""
    spec = catalog.spec(table)
    where = dict(where or {})
    bad = [c for c in where if not spec.has(c)]
    if bad:
        raise ValueError(f"unknown column(s) {bad} for {table}")
    q = _Query(spec, where, _parse_order(spec, order_by), int(limit) if limit else None)
    plan, notes = _plan(spec.serve)
    home: Source = "lakebase" if spec.serve else "warehouse"
    key = (table, q.key(), tuple(plan))

    def build() -> ReadResult:
        return _run_tiers(table, plan, notes, home, {
            "lakebase": lambda: _project(_lakebase_rows(q), spec),
            "warehouse": lambda: _project(_warehouse_rows(q), spec),
            "synthetic": lambda: _snapshot_select(q),
        })

    return _cached(key, build)


def envelope(result: ReadResult, data: Any) -> dict:
    """``{"source", "as_of", "degraded_reason", "data"}`` — the read envelope every data GET returns."""
    return {"source": result.source, "as_of": result.as_of, "degraded_reason": result.degraded_reason or None,
            "data": clean(data)}


def combine(*results: ReadResult | None) -> ReadResult:
    """One envelope source for a view built from several reads: as good as its worst degraded read."""
    rs = [r for r in results if r is not None]
    if not rs:
        return ReadResult([], "synthetic", snapshot.as_of(), "no data read", None, "lakebase")
    degraded = [r for r in rs if r.degraded]
    if degraded:
        source = max((r.source for r in degraded), key=lambda t: RANK[t])
    else:
        source = min((r.source for r in rs), key=lambda t: RANK[t])
    reasons: list[str] = []
    for r in rs:
        for part in (r.degraded_reason or "").split("; "):
            tagged = f"{r.table}: {part}" if r.table and part and not part.startswith(r.table) else part
            if part and r.degraded and tagged not in reasons:
                reasons.append(tagged)
    as_ofs = [r.as_of for r in rs if r.as_of]
    return ReadResult([], source, min(as_ofs) if as_ofs else None, "; ".join(reasons) or None, None,  # type: ignore[arg-type]
                      min((r.home for r in rs), key=lambda t: RANK[t]))


def tier_status() -> dict:
    return {"breakers": {k: b.state() for k, b in BREAKERS.items()}, "pinned": pinned_tier(),
            "snapshot": {"tables": len(snapshot.tables()), "as_of": snapshot.as_of()}}


def reset() -> None:
    """Tests: clear caches and breakers."""
    invalidate()
    for b in BREAKERS.values():
        b.reset()
    with _snap_lock:
        _snap_norm.clear()
    snapshot.clear_cache()


__all__ = ["ReadResult", "read_table", "envelope", "combine", "force_tier", "tier_override", "pinned_tier",
           "invalidate", "tier_status", "snapshot_rows", "reset"]
