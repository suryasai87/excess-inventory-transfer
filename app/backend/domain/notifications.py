"""Notifications for the acting identity (``GET /api/notifications``, ``POST /api/notifications/read``) and the SLA
breach sweep: a background pass that records one ``SLA_BREACH`` notification (assignee + requester) and one
``sla_breach`` activity event per PENDING step that passed its due time — exactly once per step."""
from __future__ import annotations

import logging
from typing import Any

from psycopg import sql

from backend.core import lakebase, migrations, writes
from backend.core.config import get_settings
from backend.core.errors import Forbidden, ValidationFailed
from backend.core.identity import Actor
from backend.domain import clock, feed
from backend.domain import reference as ref
from backend.domain.repo import MemRepo
from backend.domain.views import notification_out

log = logging.getLogger("eit.notifications")


def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def list_view(repo: MemRepo, actor: Actor, unread_only: bool = False, limit: int = 50) -> dict[str, Any]:
    people = repo.people_map()
    items = repo.notifications(actor.email, unread_only=unread_only, limit=max(1, min(limit, 200)))
    return {"items": [notification_out(n, people) for n in items], "unread": repo.unread_count(actor.email)}


def mark_read(actor: Actor, ids: Any, all_: bool) -> dict[str, Any]:
    if not all_:
        if not isinstance(ids, list) or not ids:
            raise ValidationFailed("send ids: [notification ids] or all: true")
        try:
            id_list = [int(i) for i in ids]
        except (TypeError, ValueError):
            raise ValidationFailed("ids must be notification ids") from None
    with writes.transaction() as conn:
        if actor.anonymous:
            raise Forbidden("sign in first")
        now = clock.now()
        if all_:
            n = conn.execute(sql.SQL("UPDATE {} SET read_at = %s WHERE recipient_email = %s AND read_at IS NULL")
                             .format(_t("notification")), (now, actor.email)).rowcount
        else:
            n = conn.execute(sql.SQL("UPDATE {} SET read_at = %s WHERE recipient_email = %s AND read_at IS NULL "
                                     "AND notification_id = ANY(%s)").format(_t("notification")),
                             (now, actor.email, id_list)).rowcount
        unread = conn.execute(sql.SQL("SELECT count(*) FROM {} WHERE recipient_email = %s AND read_at IS NULL")
                              .format(_t("notification")), (actor.email,)).fetchone()[0]
    return {"ok": True, "updated": int(n), "unread": int(unread)}


def sweep_sla_breaches() -> int:
    """Record newly breached PENDING steps. Returns how many were recorded; never raises."""
    if get_settings().kiosk or migrations.state().get("status") != "ok":
        return 0
    try:
        with lakebase.connection() as conn:
            with conn.transaction():
                now = clock.now()
                rows = lakebase.fetch_all(conn, sql.SQL(
                    "SELECT s.step_id, s.request_id, s.stage, s.assignee_email, s.sla_due_at, r.requester_email "
                    "FROM {} s JOIN {} r ON r.request_id = s.request_id "
                    "WHERE s.status = 'PENDING' AND s.sla_due_at < %s AND r.status = 'IN_REVIEW' "
                    "AND NOT EXISTS (SELECT 1 FROM {} e WHERE e.kind = 'sla_breach' AND e.request_id = s.request_id "
                    "AND (e.payload->>'step_id')::bigint = s.step_id) FOR UPDATE OF s SKIP LOCKED").format(
                    _t("approval_step"), _t("transfer_request"), _t("activity_event")), (now,))
                for r in rows:
                    feed.insert_event(conn, occurred_at=now, request_id=r["request_id"], actor="system", real_user=None,
                                      kind="sla_breach",
                                      summary_text=feed.summary("sla_breach", "Workflow engine", r["request_id"],
                                                                stage=r["stage"]),
                                      payload={"stage": r["stage"], "step_id": int(r["step_id"]),
                                               "assignee": r["assignee_email"]})
                    feed.notify(conn, recipients=[r["assignee_email"], r["requester_email"]], kind="SLA_BREACH",
                                title=f"{ref.stage_label(r['stage'])} SLA breached on {r['request_id']}",
                                body=f"Due {clock.as_utc(r['sla_due_at']):%d %b %H:%M} UTC.",
                                request_id=r["request_id"], actor=None, created_at=now)
                return len(rows)
    except Exception as exc:  # noqa: BLE001 — a background sweep must never crash the app
        log.info("SLA sweep skipped: %s", getattr(exc, "detail", None) or exc)
        return 0
