"""Transfer waves (two-week sprints): summaries, detail with burndown (from the activity history) and velocity, and
the coordinator writes ``POST /api/waves`` / ``PATCH /api/waves/{id}`` (one ACTIVE wave — a partial UNIQUE index)."""
from __future__ import annotations

import datetime as dt
from typing import Any

from psycopg import sql

from backend.core import audit, lakebase, writes
from backend.core.config import get_settings
from backend.core.errors import Conflict, Forbidden, NotFound, ValidationFailed
from backend.core.identity import Actor
from backend.core.jsonutil import parse_date
from backend.domain import clock, perms
from backend.domain import reference as ref
from backend.domain.seed import wave_id_for
from backend.domain.views import Ctx, day, num, summary_out


def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def _committed(req: dict) -> bool:
    return req["status"] not in ("REJECTED", "CANCELLED")


def wave_out(w: dict, requests: list[dict], today: dt.date) -> dict[str, Any]:
    mine = [r for r in requests if r.get("wave_id") == w["wave_id"]]
    committed = [r for r in mine if _committed(r)]
    done = [r for r in mine if r["status"] == "RECEIVED"]
    by_col: dict[str, int] = {}
    for r in mine:
        col = ref.column_of(r["status"], r.get("current_stage"))
        by_col[col] = by_col.get(col, 0) + 1
    end = parse_date(w["end_date"])
    days_left = None if w["status"] == "CLOSED" or end is None else max(0, (end - today).days)
    return {"wave_id": w["wave_id"], "name": w["name"], "start_date": day(w["start_date"]), "end_date": day(w["end_date"]),
            "status": w["status"], "goal": w.get("goal") or "", "capacity_value_usd": num(w.get("capacity_value_usd")),
            "capacity_requests": int(w.get("capacity_requests") or 0), "committed_requests": len(committed),
            "committed_value_usd": round(sum(num(r["value_usd"]) for r in committed), 2),
            "completed_requests": len(done), "completed_value_usd": round(sum(num(r["value_usd"]) for r in done), 2),
            "by_column": by_col, "days_left": days_left}


def list_view(repo) -> list[dict]:
    requests = repo.requests()
    today = clock.today()
    order = {"ACTIVE": 0, "PLANNED": 1, "CLOSED": 2}
    waves = sorted(repo.waves(), key=lambda w: (order.get(w["status"], 3), str(w["start_date"])))
    return [wave_out(w, requests, today) for w in waves]


def _burndown(w: dict, wave_reqs: list[dict], events: list[dict], now: dt.datetime) -> list[dict[str, Any]]:
    start, end = parse_date(w["start_date"]), parse_date(w["end_date"])
    if start is None or end is None or start > now.date():
        return []
    last = min(end, now.date())
    added: dict[str, dt.datetime] = {}
    for e in events:
        if e.get("kind") == "assign_wave" and (e.get("payload") or {}).get("to") == w["wave_id"]:
            added[e["request_id"]] = clock.as_utc(e["occurred_at"])  # type: ignore[assignment]
    wave_start = dt.datetime.combine(start, dt.time(0, 0), clock.UTC)
    rows = []
    total = len(wave_reqs)
    span = max(1, (end - start).days)
    d = start
    while d <= last:
        eod = dt.datetime.combine(d, dt.time(23, 59, 59), clock.UTC)
        remaining, value = 0, 0.0
        for r in wave_reqs:
            joined = added.get(r["request_id"]) or max(wave_start, clock.as_utc(r["created_at"]))  # type: ignore[type-var]
            if joined > eod:
                continue
            completed = clock.as_utc(r.get("completed_at"))
            if completed is not None and completed <= eod:
                continue
            remaining += 1
            value += num(r["value_usd"])
        ideal = round(total * max(0.0, (end - d).days / span), 2)
        rows.append({"date": d.isoformat(), "remaining_requests": remaining, "remaining_value_usd": round(value, 2),
                     "ideal_requests": ideal})
        d += dt.timedelta(days=1)
    return rows


def detail_view(repo, wave_id: str) -> dict[str, Any]:
    waves = {w["wave_id"]: w for w in repo.waves()}
    w = waves.get(wave_id)
    if w is None:
        raise NotFound(f"no wave {wave_id}")
    ctx = Ctx(repo)
    requests = repo.requests()
    in_wave = [r for r in requests if r.get("wave_id") == wave_id]
    backlog = [r for r in requests if not r.get("wave_id") and r["status"] in ref.OPEN_STATUSES]
    events = repo.activity(request_ids={r["request_id"] for r in in_wave}, kinds=("assign_wave",)) if in_wave else []
    velocity = []
    for vw in sorted(waves.values(), key=lambda x: str(x["start_date"])):
        if vw["status"] == "PLANNED":
            continue
        done = [r for r in requests if r.get("wave_id") == vw["wave_id"] and r["status"] == "RECEIVED"]
        velocity.append({"wave_id": vw["wave_id"], "name": vw["name"], "completed_requests": len(done),
                         "completed_value_usd": round(sum(num(r["value_usd"]) for r in done), 2)})

    def key(r: dict) -> tuple:
        return (ref.PRIORITY_RANK.get(r["priority"], 0) * -1, r["request_id"])

    return {"wave": wave_out(w, requests, ctx.today),
            "requests": [summary_out(r, ctx) for r in sorted(in_wave, key=key)],
            "backlog": [summary_out(r, ctx) for r in sorted(backlog, key=key)],
            "burndown": _burndown(w, [r for r in in_wave if _committed(r)], events, ctx.now),
            "velocity": velocity}


# ---------------------------------------------------------------------------------------------- writes

def _money(v: Any, what: str) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise ValidationFailed(f"{what} must be a number") from None
    if f < 0:
        raise ValidationFailed(f"{what} cannot be negative")
    return round(f, 2)


def _count(v: Any, what: str) -> int:
    if isinstance(v, bool):
        raise ValidationFailed(f"{what} must be a whole number")
    try:
        n = int(v)
    except (TypeError, ValueError):
        raise ValidationFailed(f"{what} must be a whole number") from None
    if n < 0:
        raise ValidationFailed(f"{what} cannot be negative")
    return n


def create_wave(actor: Actor, body: dict[str, Any]) -> dict[str, Any]:
    name = (body.get("name") or "").strip()
    if not name:
        raise ValidationFailed("name is required")
    start, end = parse_date(body.get("start_date")), parse_date(body.get("end_date"))
    if start is None or end is None:
        raise ValidationFailed("start_date and end_date are required ISO dates")
    if end < start:
        raise ValidationFailed("end_date must be on or after start_date")
    goal = (body.get("goal") or "").strip()[:500]
    cap_v = _money(body.get("capacity_value_usd", 0), "capacity_value_usd")
    cap_n = _count(body.get("capacity_requests", 0), "capacity_requests")
    with writes.transaction() as conn:
        if not perms.coordinates(actor):
            raise Forbidden("planning waves requires a coordinator (CoE) identity")
        wid = wave_id_for(start)
        existing = {r[0] for r in conn.execute(sql.SQL("SELECT wave_id FROM {} WHERE wave_id LIKE %s").format(
            _t("transfer_wave")), (wid + "%",)).fetchall()}
        if wid in existing:
            n = 2
            while f"{wid}-{n}" in existing:
                n += 1
            wid = f"{wid}-{n}"
        now = clock.now()
        row = {"wave_id": wid, "name": name[:120], "start_date": start, "end_date": end, "status": "PLANNED",
               "goal": goal, "capacity_value_usd": cap_v, "capacity_requests": cap_n, "created_by": actor.email,
               "created_at": now, "updated_at": now}
        conn.execute(sql.SQL("INSERT INTO {} (wave_id, name, start_date, end_date, status, goal, capacity_value_usd, "
                             "capacity_requests, created_by, created_at, updated_at) VALUES (%s, %s, %s, %s, %s, %s, %s, "
                             "%s, %s, %s, %s)").format(_t("transfer_wave")), tuple(row.values()))
        audit.record(conn, actor.email, "wave.create", "transfer_wave", wid, after=row,
                     reason=(body.get("reason") or "").strip(), real_user=actor.real_email)
        reqs = lakebase.fetch_all(conn, sql.SQL("SELECT * FROM {} WHERE wave_id = %s").format(_t("transfer_request")), (wid,))
    return wave_out(row, reqs, clock.today())


TRANSITIONS = {"PLANNED": {"ACTIVE", "CLOSED"}, "ACTIVE": {"CLOSED"}, "CLOSED": set()}


def update_wave(actor: Actor, wave_id: str, body: dict[str, Any]) -> dict[str, Any]:
    changes: dict[str, Any] = {}
    status = body.get("status")
    if status is not None:
        status = str(status).upper()
        if status not in ref.WAVE_STATUSES:
            raise ValidationFailed(f"status must be one of {', '.join(ref.WAVE_STATUSES)}")
        changes["status"] = status
    if body.get("goal") is not None:
        changes["goal"] = str(body["goal"]).strip()[:500]
    if body.get("capacity_value_usd") is not None:
        changes["capacity_value_usd"] = _money(body["capacity_value_usd"], "capacity_value_usd")
    if body.get("capacity_requests") is not None:
        changes["capacity_requests"] = _count(body["capacity_requests"], "capacity_requests")
    if not changes:
        raise ValidationFailed("nothing to change (status, goal, capacity_value_usd, capacity_requests)")
    reason = (body.get("reason") or "").strip()
    with writes.transaction() as conn:
        if not perms.coordinates(actor):
            raise Forbidden("planning waves requires a coordinator (CoE) identity")
        rows = lakebase.fetch_all(conn, sql.SQL("SELECT * FROM {} WHERE wave_id = %s FOR UPDATE").format(
            _t("transfer_wave")), (wave_id,))
        if not rows:
            raise NotFound(f"no wave {wave_id}")
        w = rows[0]
        if "status" in changes and changes["status"] != w["status"]:
            if changes["status"] not in TRANSITIONS[w["status"]]:
                raise Conflict(f"a {w['status']} wave cannot become {changes['status']}", code="invalid_transition")
            if changes["status"] == "ACTIVE":
                other = conn.execute(sql.SQL("SELECT wave_id FROM {} WHERE status = 'ACTIVE' AND wave_id <> %s").format(
                    _t("transfer_wave")), (wave_id,)).fetchone()
                if other:
                    raise Conflict(f"{other[0]} is already active — close it first", code="active_wave_exists",
                                   extra={"active_wave_id": other[0]})
        elif "status" in changes:
            changes.pop("status")
        if w["status"] == "CLOSED" and changes:
            raise Conflict("a closed wave cannot be changed", code="invalid_transition")
        now = clock.now()
        if changes:
            sets = sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(k)) for k in changes)
            conn.execute(sql.SQL("UPDATE {} SET {}, updated_at = %s WHERE wave_id = %s").format(_t("transfer_wave"), sets),
                         (*changes.values(), now, wave_id))
            audit.record(conn, actor.email, "wave.update", "transfer_wave", wave_id,
                         before={k: w.get(k) for k in changes}, after=changes, reason=reason, real_user=actor.real_email)
        w = {**w, **changes, "updated_at": now}
        reqs = lakebase.fetch_all(conn, sql.SQL("SELECT * FROM {}").format(_t("transfer_request")))
    return wave_out(w, reqs, clock.today())
