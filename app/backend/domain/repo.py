"""Workflow read repositories — every workflow view reads through one of these, so the live store and the
degraded view answer with identical shapes:

* ``PgRepo``  the Lakebase app schema (on one pooled connection; small tables loaded once per request)
* ``MemRepo`` the labelled, **read-only synthetic view** built in memory from the same seed as Admin › Reset demo
  (``seed.build``), used when the app schema is unreachable, not migrated or not seeded yet.

``workflow_read()`` picks the repo and says why it degraded. Writes never use this module's fallback: they go
through ``core.writes.transaction()`` and fail loudly.
"""
from __future__ import annotations

import datetime as dt
import logging
import threading
import time
from contextlib import contextmanager
from typing import Any, Iterator

from psycopg import sql

from backend.core import lakebase, migrations
from backend.core.config import get_settings
from backend.core.jsonutil import iso_ts
from backend.domain import clock

log = logging.getLogger("eit.repo")

TABLES = ("person", "routing_rule", "transfer_wave", "transfer_request", "approval_step", "reroute_event",
          "sap_movement_order", "comment", "activity_event", "notification", "routing_rule_version")


def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def _sort_key_ts(v: Any) -> float:
    if isinstance(v, dt.datetime):
        return clock.as_utc(v).timestamp()  # type: ignore[union-attr]
    return 0.0


class MemRepo:
    """In-memory repository over ``{table: [rows]}`` (the synthetic view, and the base of ``PgRepo``)."""

    source = "synthetic"

    def __init__(self, data: dict[str, list[dict]] | None = None, *, as_of: str | None = None,
                 degraded_reason: str | None = None) -> None:
        self._data: dict[str, list[dict]] = {k: list(v) for k, v in (data or {}).items()}
        self.as_of = as_of
        self.degraded_reason = degraded_reason

    # ---- table access (PgRepo overrides _rows)
    def _rows(self, table: str) -> list[dict]:
        return self._data.get(table, [])

    def people_map(self) -> dict[str, dict]:
        return {p["email"]: p for p in self._rows("person")}

    def rules(self) -> list[dict]:
        return sorted(self._rows("routing_rule"), key=lambda r: r["rule_id"])

    def waves(self) -> list[dict]:
        return sorted(self._rows("transfer_wave"), key=lambda w: (w["start_date"], w["wave_id"]))

    def requests(self) -> list[dict]:
        return sorted(self._rows("transfer_request"), key=lambda r: r["request_id"])

    def request(self, request_id: str) -> dict | None:
        for r in self._rows("transfer_request"):
            if r["request_id"] == request_id:
                return r
        return None

    def steps_by_request(self) -> dict[str, list[dict]]:
        out: dict[str, list[dict]] = {}
        for s in self._rows("approval_step"):
            out.setdefault(s["request_id"], []).append(s)
        for v in out.values():
            v.sort(key=lambda s: s["seq"])
        return out

    def steps_for(self, request_id: str) -> list[dict]:
        return self.steps_by_request().get(request_id, [])

    def comments_for(self, request_id: str) -> list[dict]:
        rows = [c for c in self._rows("comment") if c["request_id"] == request_id]
        return sorted(rows, key=lambda c: (_sort_key_ts(c.get("created_at")), c["comment_id"]))

    def comment(self, comment_id: int) -> dict | None:
        for c in self._rows("comment"):
            if c["comment_id"] == comment_id:
                return c
        return None

    def comment_stats(self) -> dict[str, dict[str, int]]:
        out: dict[str, dict[str, int]] = {}
        for c in self._rows("comment"):
            s = out.setdefault(c["request_id"], {"count": 0, "open_questions": 0})
            if c.get("kind") != "SYSTEM":
                s["count"] += 1
            if c.get("kind") == "QUESTION" and c.get("parent_id") is None and not c.get("resolved"):
                s["open_questions"] += 1
        return out

    def reroutes(self, request_id: str | None = None) -> list[dict]:
        rows = [e for e in self._rows("reroute_event") if request_id is None or e["request_id"] == request_id]
        return sorted(rows, key=lambda e: (_sort_key_ts(e.get("created_at")), e["reroute_id"]))

    def sap_by_request(self) -> dict[str, dict]:
        return {o["request_id"]: o for o in self._rows("sap_movement_order")}

    def activity(self, request_id: str | None = None, request_ids: set[str] | None = None, since: int | None = None,
                 limit: int | None = None, newest_first: bool = False, kinds: tuple[str, ...] | None = None) -> list[dict]:
        rows = [e for e in self._rows("activity_event")
                if (request_id is None or e.get("request_id") == request_id)
                and (request_ids is None or e.get("request_id") in request_ids)
                and (since is None or e["event_id"] > since)
                and (kinds is None or e.get("kind") in kinds)]
        rows.sort(key=lambda e: e["event_id"], reverse=newest_first)
        return rows[:limit] if limit else rows

    def max_event_id(self) -> int | None:
        ids = [e["event_id"] for e in self._rows("activity_event")]
        return max(ids) if ids else None

    def notifications(self, recipient: str, unread_only: bool = False, kinds: tuple[str, ...] | None = None,
                      limit: int = 100) -> list[dict]:
        rows = [n for n in self._rows("notification") if n["recipient_email"] == recipient
                and (not unread_only or n.get("read_at") is None) and (kinds is None or n.get("kind") in kinds)]
        rows.sort(key=lambda n: (_sort_key_ts(n.get("created_at")), n["notification_id"]), reverse=True)
        return rows[:limit]

    def unread_count(self, recipient: str, kinds: tuple[str, ...] | None = None) -> int:
        return sum(1 for n in self._rows("notification") if n["recipient_email"] == recipient and n.get("read_at") is None
                   and (kinds is None or n.get("kind") in kinds))

    def rule_versions(self, rule_id: str) -> list[dict]:
        rows = [v for v in self._rows("routing_rule_version") if v["rule_id"] == rule_id]
        return sorted(rows, key=lambda v: v["version"], reverse=True)

    def known_rule_ids(self) -> set[str]:
        return {r["rule_id"] for r in self._rows("routing_rule")} | {v["rule_id"] for v in self._rows("routing_rule_version")}

    def counts(self) -> dict[str, int]:
        return {t: len(self._rows(t)) for t in TABLES}


class PgRepo(MemRepo):
    """The Lakebase app schema on one connection. Small tables load once (memoised); feeds query with filters."""

    source = "lakebase"
    _SMALL = ("person", "routing_rule", "transfer_wave", "transfer_request", "approval_step", "reroute_event",
              "sap_movement_order")

    def __init__(self, conn) -> None:
        super().__init__({}, as_of=iso_ts(clock.now()), degraded_reason=None)
        self.conn = conn
        self._loaded: dict[str, list[dict]] = {}

    def _rows(self, table: str) -> list[dict]:
        if table not in self._loaded:
            if table not in self._SMALL:
                raise ValueError(f"{table} is queried with filters, not loaded whole")
            self._loaded[table] = lakebase.fetch_all(self.conn, sql.SQL("SELECT * FROM {}").format(_t(table)))
        return self._loaded[table]

    def request(self, request_id: str) -> dict | None:
        if "transfer_request" in self._loaded:
            return super().request(request_id)
        rows = lakebase.fetch_all(self.conn, sql.SQL("SELECT * FROM {} WHERE request_id = %s").format(
            _t("transfer_request")), (request_id,))
        return rows[0] if rows else None

    def steps_for(self, request_id: str) -> list[dict]:
        if "approval_step" in self._loaded:
            return super().steps_for(request_id)
        return lakebase.fetch_all(self.conn, sql.SQL("SELECT * FROM {} WHERE request_id = %s ORDER BY seq").format(
            _t("approval_step")), (request_id,))

    def comments_for(self, request_id: str) -> list[dict]:
        return lakebase.fetch_all(self.conn, sql.SQL("SELECT * FROM {} WHERE request_id = %s ORDER BY created_at, "
                                                     "comment_id").format(_t("comment")), (request_id,))

    def comment(self, comment_id: int) -> dict | None:
        rows = lakebase.fetch_all(self.conn, sql.SQL("SELECT * FROM {} WHERE comment_id = %s").format(_t("comment")),
                                  (comment_id,))
        return rows[0] if rows else None

    def comment_stats(self) -> dict[str, dict[str, int]]:
        rows = lakebase.fetch_all(self.conn, sql.SQL(
            "SELECT request_id, count(*) FILTER (WHERE kind <> 'SYSTEM') AS n, "
            "count(*) FILTER (WHERE kind = 'QUESTION' AND parent_id IS NULL AND NOT resolved) AS q "
            "FROM {} GROUP BY request_id").format(_t("comment")))
        return {r["request_id"]: {"count": int(r["n"]), "open_questions": int(r["q"])} for r in rows}

    def reroutes(self, request_id: str | None = None) -> list[dict]:
        if request_id is not None and "reroute_event" not in self._loaded:
            return lakebase.fetch_all(self.conn, sql.SQL("SELECT * FROM {} WHERE request_id = %s ORDER BY created_at, "
                                                         "reroute_id").format(_t("reroute_event")), (request_id,))
        return super().reroutes(request_id)

    def activity(self, request_id: str | None = None, request_ids: set[str] | None = None, since: int | None = None,
                 limit: int | None = None, newest_first: bool = False, kinds: tuple[str, ...] | None = None) -> list[dict]:
        clauses, params = [], []
        if request_id is not None:
            clauses.append(sql.SQL("request_id = %s"))
            params.append(request_id)
        if request_ids is not None:
            clauses.append(sql.SQL("request_id = ANY(%s)"))
            params.append(sorted(request_ids))
        if since is not None:
            clauses.append(sql.SQL("event_id > %s"))
            params.append(int(since))
        if kinds is not None:
            clauses.append(sql.SQL("kind = ANY(%s)"))
            params.append(list(kinds))
        where = sql.SQL(" WHERE ") + sql.SQL(" AND ").join(clauses) if clauses else sql.SQL("")
        order = sql.SQL(" ORDER BY event_id DESC") if newest_first else sql.SQL(" ORDER BY event_id ASC")
        lim = sql.SQL(f" LIMIT {int(limit)}") if limit else sql.SQL("")
        return lakebase.fetch_all(self.conn, sql.SQL("SELECT * FROM {}").format(_t("activity_event")) + where + order + lim,
                                  params or None)

    def max_event_id(self) -> int | None:
        row = self.conn.execute(sql.SQL("SELECT max(event_id) FROM {}").format(_t("activity_event"))).fetchone()
        return int(row[0]) if row and row[0] is not None else None

    def notifications(self, recipient: str, unread_only: bool = False, kinds: tuple[str, ...] | None = None,
                      limit: int = 100) -> list[dict]:
        q = sql.SQL("SELECT * FROM {} WHERE recipient_email = %s").format(_t("notification"))
        params: list[Any] = [recipient]
        if unread_only:
            q += sql.SQL(" AND read_at IS NULL")
        if kinds is not None:
            q += sql.SQL(" AND kind = ANY(%s)")
            params.append(list(kinds))
        q += sql.SQL(f" ORDER BY created_at DESC, notification_id DESC LIMIT {int(limit)}")
        return lakebase.fetch_all(self.conn, q, params)

    def unread_count(self, recipient: str, kinds: tuple[str, ...] | None = None) -> int:
        q = sql.SQL("SELECT count(*) FROM {} WHERE recipient_email = %s AND read_at IS NULL").format(_t("notification"))
        params: list[Any] = [recipient]
        if kinds is not None:
            q += sql.SQL(" AND kind = ANY(%s)")
            params.append(list(kinds))
        return int(self.conn.execute(q, params).fetchone()[0])

    def rule_versions(self, rule_id: str) -> list[dict]:
        return lakebase.fetch_all(self.conn, sql.SQL("SELECT * FROM {} WHERE rule_id = %s ORDER BY version DESC").format(
            _t("routing_rule_version")), (rule_id,))

    def known_rule_ids(self) -> set[str]:
        rows = self.conn.execute(sql.SQL("SELECT rule_id FROM {} UNION SELECT rule_id FROM {}").format(
            _t("routing_rule"), _t("routing_rule_version"))).fetchall()
        return {r[0] for r in rows}

    def counts(self) -> dict[str, int]:
        q = sql.SQL(" UNION ALL ").join(
            sql.SQL("SELECT {} AS t, count(*) AS n FROM {}").format(sql.Literal(t), _t(t)) for t in TABLES)
        return {r[0]: int(r[1]) for r in self.conn.execute(q).fetchall()}


# ---------------------------------------------------------------------------------------------- synthetic view

_syn_lock = threading.Lock()
_syn: dict[str, Any] = {"key": None, "data": None, "as_of": None}
SYNTHETIC_TTL_S = 3600.0


def synthetic_data() -> tuple[dict[str, list[dict]], str]:
    """The seed built in memory (rebuilt hourly so SLA clocks and 'relative to today' stay plausible)."""
    from backend.domain import seed

    now = clock.now()
    key = now.strftime("%Y-%m-%dT%H")
    with _syn_lock:
        if _syn["key"] == key and _syn["data"] is not None:
            return _syn["data"], _syn["as_of"]
    data = seed.build(now)
    with _syn_lock:
        _syn.update(key=key, data=data, as_of=iso_ts(now))
    return data, iso_ts(now)


def synthetic_repo(reason: str) -> MemRepo:
    data, as_of = synthetic_data()
    return MemRepo(data, as_of=as_of, degraded_reason=reason)


def reset_synthetic() -> None:
    with _syn_lock:
        _syn.update(key=None, data=None, as_of=None)


# ---------------------------------------------------------------------------------------------- read entry point

_seeded: dict[str, Any] = {"schema": None, "ok": False, "at": 0.0}
SEEDED_RECHECK_S = 15.0


def _is_seeded(conn) -> bool:
    schema = get_settings().app_schema
    if _seeded["schema"] == schema and _seeded["ok"]:
        return True
    if _seeded["schema"] == schema and time.time() - _seeded["at"] < 2.0:
        return bool(_seeded["ok"])
    row = conn.execute(sql.SQL("SELECT EXISTS (SELECT 1 FROM {})").format(_t("person"))).fetchone()
    ok = bool(row and row[0])
    _seeded.update(schema=schema, ok=ok, at=time.time())
    return ok


def mark_seeded(ok: bool = True) -> None:
    _seeded.update(schema=get_settings().app_schema, ok=ok, at=time.time())


_force_synthetic = threading.local()


@contextmanager
def force_synthetic(reason: str) -> Iterator[None]:
    """Recompute a view from the synthetic workflow view (used when a live view failed mid-way)."""
    prev = getattr(_force_synthetic, "reason", None)
    _force_synthetic.reason = reason
    try:
        yield
    finally:
        _force_synthetic.reason = prev


@contextmanager
def workflow_read() -> Iterator[MemRepo]:
    """The live app-schema repo, or the labelled synthetic view (with ``degraded_reason``). Never raises for store
    problems; errors raised by the caller's own code propagate."""
    from backend.core.reader import pinned_tier

    forced = getattr(_force_synthetic, "reason", None)
    if forced:
        yield synthetic_repo(forced)
        return
    if pinned_tier() == "synthetic":
        yield synthetic_repo("workflow store pinned to the synthetic view (EIT_FORCE_TIER=synthetic)")
        return
    state = migrations.state()
    if state.get("status") != "ok":
        why = state.get("error") or ("migrations pending" if state.get("status") == "pending" else state.get("status"))
        yield synthetic_repo(f"app schema not ready ({why}) — showing the read-only synthetic workflow view")
        return
    try:
        cm = lakebase.connection()
        conn = cm.__enter__()
    except Exception as exc:  # noqa: BLE001 — store down → the synthetic view answers
        detail = getattr(exc, "detail", None) or f"{type(exc).__name__}: {str(exc)[:160]}"
        yield synthetic_repo(f"Lakebase unavailable ({detail}) — showing the read-only synthetic workflow view")
        return
    try:
        try:
            seeded = _is_seeded(conn)
        except Exception as exc:  # noqa: BLE001
            seeded, why = False, f"{type(exc).__name__}: {str(exc)[:160]}"
        else:
            why = "the app schema has no demo data yet (seed pending)"
        if not seeded:
            yield synthetic_repo(f"{why} — showing the read-only synthetic workflow view")
            return
        yield PgRepo(conn)
    finally:
        cm.__exit__(None, None, None)
