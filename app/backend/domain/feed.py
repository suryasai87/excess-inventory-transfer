"""Activity events (the live feed behind ``/api/events``) and notifications — written on the caller's connection so
they commit in the same transaction as the change they describe. ``summary()`` is shared with the seed so the
back-filled history reads exactly like live activity."""
from __future__ import annotations

import datetime as dt
from typing import Any

from psycopg import sql
from psycopg.types.json import Jsonb

from backend.core.config import get_settings
from backend.core.jsonutil import clean
from backend.domain import reference as ref

VERBS = {
    "create": "created", "edit": "edited", "submit": "submitted", "approve": "approved", "reject": "rejected",
    "request_info": "asked for information on", "provide_info": "answered the question on", "reroute": "rerouted",
    "nudge": "nudged the approver of", "send_to_sap": "sent to SAP (simulated)", "goods_issue": "posted goods issue for",
    "goods_receipt": "posted goods receipt for", "cancel": "cancelled", "assign_wave": "planned",
    "comment": "commented on", "question": "asked a question on", "resolve": "resolved a thread on",
    "sla_breach": "SLA breached on",
}


def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def summary(kind: str, actor_name: str, request_id: str | None, *, stage: str | None = None, extra: str = "") -> str:
    verb = VERBS.get(kind, kind.replace("_", " "))
    stage_txt = f" {ref.stage_label(stage)}" if stage and kind in ("approve", "reject", "request_info", "provide_info",
                                                                   "reroute", "nudge", "sla_breach") else ""
    if kind in ("approve", "reject"):
        text = f"{actor_name} {verb}{stage_txt} for {request_id}"
    elif kind == "reroute":
        text = f"{actor_name} {verb}{stage_txt} on {request_id}"
    elif kind == "sla_breach":
        text = f"{ref.stage_label(stage)} SLA breached on {request_id}"
    elif kind == "assign_wave":
        text = f"{actor_name} {verb} {request_id}"
    else:
        text = f"{actor_name} {verb} {request_id}" if request_id else f"{actor_name} {verb}"
    return f"{text}{(' — ' + extra) if extra else ''}"


def insert_event(conn, *, occurred_at: dt.datetime, request_id: str | None, actor: str, real_user: str | None,
                 kind: str, summary_text: str, payload: dict[str, Any] | None = None) -> int:
    row = conn.execute(
        sql.SQL("INSERT INTO {} (occurred_at, request_id, actor_email, real_user, kind, summary, payload) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING event_id").format(_t("activity_event")),
        (occurred_at, request_id, actor, real_user, kind, summary_text[:500],
         Jsonb(clean(payload)) if payload is not None else None)).fetchone()
    return int(row[0])


def notify(conn, *, recipients: list[str | None], kind: str, title: str, body: str = "", request_id: str | None,
           actor: str | None, created_at: dt.datetime, exclude: tuple[str | None, ...] = ()) -> int:
    """One notification per distinct recipient (never to ``exclude`` — usually the actor themselves)."""
    seen: set[str] = set()
    n = 0
    for r in recipients:
        if not r or r in seen or r in exclude:
            continue
        seen.add(r)
        conn.execute(sql.SQL("INSERT INTO {} (recipient_email, request_id, kind, title, body, actor_email, created_at) "
                             "VALUES (%s, %s, %s, %s, %s, %s, %s)").format(_t("notification")),
                     (r, request_id, kind, title[:300], body[:2000], actor, created_at))
        n += 1
    return n
