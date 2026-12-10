"""The workflow state machine (CONTRACT §4) — the ONLY code that changes a transfer request's state.

Every action runs in one Lakebase transaction: lock the request row ``FOR UPDATE`` → idempotency replay →
permission (403) → ``expected_version`` (409 ``version_conflict``) → state (409 ``invalid_transition``) → change →
``version + 1`` → ``activity_event`` + ``audit_trail`` + notifications (+ comments) on the same connection → the
full ``RequestDetail``, recorded under the ``Idempotency-Key`` when one is sent.

Write order seen by a client: 400 ``validation`` → 503 ``store_unavailable`` | ``kiosk`` | ``not_provisioned`` →
403 ``forbidden`` → 409 ``version_conflict`` | ``invalid_transition`` | ``duplicate`` | ``rate_limited`` → 2xx.
"""
from __future__ import annotations

import datetime as dt
from typing import Any, Callable

from psycopg import sql
from psycopg.types.json import Jsonb

from backend.core import audit, lakebase, writes
from backend.core.config import get_settings
from backend.core.errors import Conflict, Forbidden, NotFound, ValidationFailed
from backend.core.identity import Actor, is_email, normalise_email
from backend.core.jsonutil import clean, parse_date
from backend.domain import clock, comments, feed, lakehouse, perms, receipts, routing
from backend.domain import reference as ref
from backend.domain.people import name_of
from backend.domain.repo import PgRepo
from backend.domain.seed import request_tags, sap_payload
from backend.domain.views import Ctx, detail_out

AUTO_REASON = {"delegate_ooo": "OUT_OF_OFFICE", "backup_inactive": "APPROVER_CHANGED_ROLE", "fallback_queue": "OTHER"}
MIN_REASON = 3


def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _need_reason(value: Any, what: str) -> str:
    r = _text(value)
    if len(r) < MIN_REASON:
        raise ValidationFailed(f"{what} requires a reason (at least {MIN_REASON} characters)", code="reason_required")
    return r[:1000]


def _lock(conn, request_id: str) -> dict:
    rows = lakebase.fetch_all(conn, sql.SQL("SELECT * FROM {} WHERE request_id = %s FOR UPDATE").format(
        _t("transfer_request")), (request_id,))
    if not rows:
        raise NotFound(f"no transfer request {request_id}")
    return rows[0]


def _detail(conn, request_id: str, actor: Actor, now: dt.datetime) -> dict:
    repo = PgRepo(conn)
    req = repo.request(request_id)
    opp, _ = lakehouse.opportunity(req.get("opportunity_id")) if req else (None, None)
    return detail_out(req, Ctx(repo, now), actor, opportunity=opp, read_only=False)  # type: ignore[arg-type]


def _bump(conn, request_id: str, now: dt.datetime, **fields: Any) -> None:
    sets = [sql.SQL("version = version + 1"), sql.SQL("updated_at = %s")]
    params: list[Any] = [now]
    for k, v in fields.items():
        sets.append(sql.SQL("{} = %s").format(sql.Identifier(k)))
        params.append(v)
    conn.execute(sql.SQL("UPDATE {} SET {} WHERE request_id = %s").format(_t("transfer_request"),
                                                                         sql.SQL(", ").join(sets)), (*params, request_id))


def _set_step(conn, step_id: int, **fields: Any) -> None:
    sets = sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(k)) for k in fields)
    conn.execute(sql.SQL("UPDATE {} SET {} WHERE step_id = %s").format(_t("approval_step"), sets),
                 (*fields.values(), step_id))


class _Act:
    """Everything one action handler needs."""

    def __init__(self, conn, actor: Actor, req: dict, repo: PgRepo, body: dict, now: dt.datetime, override: bool):
        self.conn, self.actor, self.req, self.repo, self.body, self.now = conn, actor, req, repo, body, now
        self.override = override
        self.people = repo.people_map()
        self.steps = repo.steps_for(req["request_id"])
        self.step = perms.active_step(self.steps)
        self.rid = req["request_id"]
        self.payload: dict[str, Any] = {}
        self.extra = ""
        self.audit_reason = ""
        self.fields: dict[str, Any] = {}

    @property
    def me(self) -> str:
        return self.actor.email

    def name(self, email: str | None) -> str:
        return name_of(email, self.people)

    def comment(self, body: str, kind: str, stage: str | None, parent_id: int | None = None,
                thread_id: int | None = None, mentions: list[str] | None = None) -> int:
        return comments.insert_comment(self.conn, request_id=self.rid, author=self.me, real_user=self.actor.real_email,
                                       body=body, kind=kind, stage=stage,
                                       mentions=mentions if mentions is not None else comments.parse_mentions(body, self.people),
                                       parent_id=parent_id, created_at=self.now, thread_id=thread_id)

    def notify(self, recipients: list[str | None], kind: str, title: str, body: str = "") -> None:
        feed.notify(self.conn, recipients=recipients, kind=kind, title=title, body=body, request_id=self.rid,
                    actor=self.me, created_at=self.now, exclude=(self.me,))


# ---------------------------------------------------------------------------------------------- handlers

def _route_and_submit(a: _Act) -> None:
    req = a.req
    decisions = routing.resolve({"franchise": req["franchise"], "source_region": req["source_region"],
                                 "dest_region": req["dest_region"], "value_usd": float(req["value_usd"])},
                                a.repo.rules(), a.people, a.now.date())
    for d in decisions:
        first = d["seq"] == 1
        row = a.conn.execute(sql.SQL(
            "INSERT INTO {} (request_id, stage, seq, assignee_email, original_assignee_email, assigned_via, rule_id, "
            "rule_version, routing_warnings, status, sla_hours, activated_at, sla_due_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING step_id").format(_t("approval_step")),
            (a.rid, d["stage"], d["seq"], d["assignee_email"],
             d["rule_approver_email"] if d["assigned_via"] != "rule" else None, d["assigned_via"], d["rule_id"],
             d["rule_version"], [w["code"] for w in d["warnings"]], "PENDING" if first else "WAITING", d["sla_hours"],
             a.now if first else None, a.now + dt.timedelta(hours=d["sla_hours"]) if first else None)).fetchone()
        if d["assigned_via"] in AUTO_REASON:
            a.conn.execute(sql.SQL(
                "INSERT INTO {} (request_id, step_id, stage, from_email, to_email, reason_code, reason_text, rule_id, "
                "rule_version, actor, real_user, created_at, auto) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, "
                "%s, true)").format(_t("reroute_event")),
                (a.rid, row[0], d["stage"], d["rule_approver_email"], d["assignee_email"], AUTO_REASON[d["assigned_via"]],
                 d["explanation"], d["rule_id"], d["rule_version"], a.me, a.actor.real_email, a.now))
    fin = decisions[0]
    a.notify([fin["assignee_email"]], "ASSIGNED", f"Finance approval: {a.rid}",
             f"{req['product_name']} · {req['source_location']} → {req['dest_location']} · ${float(req['value_usd']):,.0f}")
    a.fields.update(status="IN_REVIEW", current_stage="FINANCE", submitted_at=a.now)
    a.payload["routing"] = [{"stage": d["stage"], "assignee": d["assignee_email"], "via": d["assigned_via"],
                             "rule_id": d["rule_id"], "warnings": [w["code"] for w in d["warnings"]],
                             "explanation": d["explanation"]} for d in decisions]
    a.extra = f"Finance: {fin['assignee_name']}"


def _approve(a: _Act) -> None:
    step = a.step
    assert step is not None
    note = _text(a.body.get("note")) or None
    reason = _text(a.body.get("reason")) or None
    decision_note = " — ".join(x for x in (reason if a.override else None, note) if x) or None
    _set_step(a.conn, step["step_id"], status="APPROVED", decided_at=a.now, decided_by=a.me,
              decision_note=decision_note, override=a.override)
    stage = step["stage"]
    if a.override:
        a.comment(f"Approved {ref.stage_label(stage)} on behalf of {a.name(step['assignee_email'])} (override): {reason}"
                  + (f" — {note}" if note else ""), "DECISION", stage)
    elif note:
        a.comment(note, "DECISION", stage)
    nxt = next((s for s in a.steps if s["seq"] == step["seq"] + 1), None)
    if nxt is not None:
        _set_step(a.conn, nxt["step_id"], status="PENDING", activated_at=a.now,
                  sla_due_at=a.now + dt.timedelta(hours=int(nxt["sla_hours"])))
        a.fields["current_stage"] = nxt["stage"]
        a.notify([nxt["assignee_email"]], "ASSIGNED", f"{ref.stage_label(nxt['stage'])} approval: {a.rid}",
                 f"{ref.stage_label(stage)} approved by {a.name(a.me)}.")
        a.extra = f"next: {ref.stage_label(nxt['stage'])} · {a.name(nxt['assignee_email'])}"
    else:
        a.fields.update(status="READY_FOR_SAP", current_stage=None, approved_at=a.now)
        a.notify([a.req["requester_email"]], "APPROVED", f"{a.rid} is fully approved",
                 "Finance, Trade and IBP approved — ready for SAP (simulated).")
        a.extra = "ready for SAP"
    a.payload.update(stage=stage, override=a.override, note=note)
    a.audit_reason = reason or note or ""


def _reject(a: _Act) -> None:
    step = a.step
    assert step is not None
    reason = _need_reason(a.body.get("reason"), "rejecting")
    note = _text(a.body.get("note")) or None
    stage = step["stage"]
    _set_step(a.conn, step["step_id"], status="REJECTED", decided_at=a.now, decided_by=a.me,
              decision_note=reason + (f" — {note}" if note else ""), override=a.override, sla_paused_at=None)
    a.conn.execute(sql.SQL("UPDATE {} SET status = 'SKIPPED' WHERE request_id = %s AND status = 'WAITING'").format(
        _t("approval_step")), (a.rid,))
    prefix = (f"Rejected on behalf of {a.name(step['assignee_email'])} (override): " if a.override else "Rejected: ")
    a.comment(prefix + reason + (f" — {note}" if note else ""), "DECISION", stage)
    a.fields.update(status="REJECTED", completed_at=a.now)
    a.notify([a.req["requester_email"]], "REJECTED", f"{a.rid} was rejected at {ref.stage_label(stage)}", reason)
    a.payload.update(stage=stage, reason=reason, override=a.override)
    a.audit_reason = reason


def _request_info(a: _Act) -> None:
    step = a.step
    assert step is not None
    text = comments.validate_body(a.body.get("body"))
    stage = step["stage"]
    mentions = comments.parse_mentions(text, a.people)
    if a.req["requester_email"] not in mentions:
        mentions.append(a.req["requester_email"])
    cid = a.comment(text, "QUESTION", stage, mentions=mentions)
    _set_step(a.conn, step["step_id"], status="INFO_REQUESTED", sla_paused_at=a.now)
    a.notify([a.req["requester_email"]], "INFO_REQUESTED", f"{a.name(a.me)} needs information on {a.rid}", text[:300])
    a.notify([m for m in mentions if m != a.req["requester_email"]], "MENTION",
             f"{a.name(a.me)} mentioned you on {a.rid}", text[:300])
    a.payload.update(stage=stage, comment_id=cid, mentions=mentions, override=a.override)
    a.audit_reason = _text(a.body.get("reason"))


def _provide_info(a: _Act) -> None:
    step = a.step
    assert step is not None
    text = comments.validate_body(a.body.get("body"))
    stage = step["stage"]
    qs = [c for c in a.repo.comments_for(a.rid) if c["kind"] == "QUESTION" and c.get("parent_id") is None
          and c.get("stage") in (None, stage)]
    open_qs = [c for c in qs if not c.get("resolved")]
    question = (open_qs or qs or [None])[-1]
    if question is not None:
        tid = int(question.get("thread_id") or question["comment_id"])
        cid = a.comment(text, "ANSWER", stage, parent_id=int(question["comment_id"]), thread_id=tid)
        a.conn.execute(sql.SQL("UPDATE {} SET resolved = true, resolved_by = %s, resolved_at = %s "
                               "WHERE comment_id = %s").format(_t("comment")), (a.me, a.now, int(question["comment_id"])))
    else:
        cid = a.comment(text, "ANSWER", stage)
    paused = clock.as_utc(step.get("sla_paused_at")) or a.now
    shift = max(dt.timedelta(0), a.now - paused)
    due = clock.as_utc(step["sla_due_at"]) + shift  # type: ignore[operator]
    _set_step(a.conn, step["step_id"], status="PENDING", sla_paused_at=None, sla_due_at=due)
    a.notify([step["assignee_email"]], "INFO_PROVIDED", f"{a.name(a.me)} answered your question on {a.rid}", text[:300])
    a.payload.update(stage=stage, comment_id=cid, paused_hours=round(shift.total_seconds() / 3600, 2))


def _reroute(a: _Act) -> None:
    step = a.step
    assert step is not None
    to = normalise_email(a.body.get("to_email"))
    target = a.people.get(to)
    if target is None or not target.get("active"):
        raise ValidationFailed("to_email must be an active person in the directory", code="invalid_assignee")
    if to == step["assignee_email"]:
        raise ValidationFailed("the step is already assigned to that person", code="invalid_assignee")
    code = a.body.get("reason_code")
    text = (_text(a.body.get("reason_text")) or _text(a.body.get("reason")) or _text(a.body.get("note")))[:1000]
    frm = step["assignee_email"]
    _set_step(a.conn, step["step_id"], assignee_email=to, assigned_via="reroute",
              original_assignee_email=step.get("original_assignee_email") or frm)
    a.conn.execute(sql.SQL(
        "INSERT INTO {} (request_id, step_id, stage, from_email, to_email, reason_code, reason_text, rule_id, "
        "rule_version, actor, real_user, created_at, auto) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, "
        "false)").format(_t("reroute_event")),
        (a.rid, step["step_id"], step["stage"], frm, to, code, text, step.get("rule_id"), step.get("rule_version"),
         a.me, a.actor.real_email, a.now))
    a.comment(f"Rerouted from {a.name(frm)} to {a.name(to)} ({code})" + (f": {text}" if text else "."), "SYSTEM",
              step["stage"], mentions=[])
    a.notify([to], "REROUTED", f"{ref.stage_label(step['stage'])} approval rerouted to you: {a.rid}",
             text or f"Reason: {code}")
    a.payload.update(stage=step["stage"], **{"from": frm, "to": to, "reason_code": code})
    a.extra = f"{a.name(frm)} → {a.name(to)}"
    a.audit_reason = text or code


def _nudge(a: _Act) -> None:
    step = a.step
    assert step is not None
    if perms.nudge_rate_limited(step, a.now):
        raise Conflict("this approval was nudged less than an hour ago", code="rate_limited",
                       extra={"nudged_at": clean(step.get("nudged_at"))})
    _set_step(a.conn, step["step_id"], nudged_at=a.now)
    note = _text(a.body.get("note"))
    a.notify([step["assignee_email"]], "NUDGE", f"{a.name(a.me)} nudged you on {a.rid}",
             note or f"{ref.stage_label(step['stage'])} approval is waiting.")
    a.payload.update(stage=step["stage"], assignee=step["assignee_email"])


def _send_to_sap(a: _Act) -> None:
    n = a.conn.execute(sql.SQL("SELECT nextval({}::regclass)").format(
        sql.Literal(f'"{get_settings().app_schema}".sap_sto_seq'))).fetchone()[0]
    sto = f"45{int(n):08d}"
    req = a.req
    a.conn.execute(sql.SQL(
        "INSERT INTO {} (sto_number, request_id, doc_type, supplying_plant, receiving_plant, sku, quantity, status, "
        "created_by, created_at, simulated, payload) VALUES (%s, %s, 'UB', %s, %s, %s, %s, 'CREATED', %s, %s, true, %s)")
        .format(_t("sap_movement_order")),
        (sto, a.rid, req["source_location"], req["dest_location"], req["sku"], int(req["quantity"]), a.me, a.now,
         Jsonb(sap_payload(sto, req["sku"], int(req["quantity"]), req["source_location"], req["dest_location"]))))
    a.fields["status"] = "SAP_POSTED"
    a.notify([req["requester_email"]], "SAP_POSTED", f"STO {sto} created for {a.rid}",
             "SAP S/4HANA (simulated) stock transport order created.")
    a.payload.update(sto_number=sto, simulated=True)
    a.extra = f"STO {sto}"


def _goods_issue(a: _Act) -> None:
    a.conn.execute(sql.SQL("UPDATE {} SET status = 'GOODS_ISSUED', goods_issued_at = %s WHERE request_id = %s").format(
        _t("sap_movement_order")), (a.now, a.rid))
    a.fields["status"] = "IN_TRANSIT"
    a.payload["simulated"] = True


def _goods_receipt(a: _Act) -> None:
    a.conn.execute(sql.SQL("UPDATE {} SET status = 'GOODS_RECEIVED', goods_received_at = %s WHERE request_id = %s")
                   .format(_t("sap_movement_order")), (a.now, a.rid))
    a.fields.update(status="RECEIVED", completed_at=a.now)
    a.notify([a.req["requester_email"]], "RECEIVED", f"{a.rid} received at {a.req['dest_location']}",
             "Goods receipt posted (simulated).")
    a.payload["simulated"] = True


def _cancel(a: _Act) -> None:
    reason = _need_reason(a.body.get("reason"), "cancelling")
    a.conn.execute(sql.SQL("UPDATE {} SET status = 'SKIPPED', sla_paused_at = NULL WHERE request_id = %s "
                           "AND status IN ('WAITING', 'PENDING', 'INFO_REQUESTED')").format(_t("approval_step")), (a.rid,))
    a.comment(f"Cancelled by {a.name(a.me)}: {reason}", "SYSTEM", None, mentions=[])
    a.fields.update(status="CANCELLED", completed_at=a.now,
                    current_stage=a.req.get("current_stage") if a.req["status"] == "IN_REVIEW" else None)
    if a.step is not None:
        a.notify([a.step["assignee_email"]], "COMMENT", f"{a.rid} was cancelled", reason)
    a.payload["reason"] = reason
    a.audit_reason = reason


def _assign_wave(a: _Act) -> None:
    wave_id = a.body.get("wave_id")
    wave_id = wave_id.strip() if isinstance(wave_id, str) and wave_id.strip() else None
    if wave_id is not None:
        row = a.conn.execute(sql.SQL("SELECT status, name FROM {} WHERE wave_id = %s").format(_t("transfer_wave")),
                             (wave_id,)).fetchone()
        if row is None:
            raise ValidationFailed(f"no wave {wave_id}", code="invalid_wave")
        if row[0] == "CLOSED":
            raise Conflict(f"{row[1]} is closed — pick an active or planned wave", code="wave_closed")
        a.extra = f"into {row[1]}"
    else:
        a.extra = "back to the backlog"
    a.payload.update(**{"from": a.req.get("wave_id"), "to": wave_id})
    a.fields["wave_id"] = wave_id


HANDLERS: dict[str, Callable[[_Act], None]] = {
    "submit": _route_and_submit, "approve": _approve, "reject": _reject, "request_info": _request_info,
    "provide_info": _provide_info, "reroute": _reroute, "nudge": _nudge, "send_to_sap": _send_to_sap,
    "goods_issue": _goods_issue, "goods_receipt": _goods_receipt, "cancel": _cancel, "assign_wave": _assign_wave,
}


# ---------------------------------------------------------------------------------------------- actions API

def validate_action(body: dict[str, Any]) -> tuple[str, int]:
    action = body.get("action")
    if action not in HANDLERS:
        raise ValidationFailed(f"action must be one of {', '.join(ref.ACTIONS)}", code="invalid_action")
    ev = body.get("expected_version")
    if isinstance(ev, bool) or not isinstance(ev, int):
        try:
            ev = int(str(ev))
        except (TypeError, ValueError):
            raise ValidationFailed("expected_version (the request's current version) is required",
                                   code="expected_version_required") from None
    if action in ("reject", "cancel"):
        _need_reason(body.get("reason"), "rejecting" if action == "reject" else "cancelling")
    if action in ("request_info", "provide_info"):
        comments.validate_body(body.get("body"))
    if action == "reroute":
        to = normalise_email(body.get("to_email"))
        if not is_email(to):
            raise ValidationFailed("to_email (an active person's email) is required", code="invalid_assignee")
        if body.get("reason_code") not in ref.REROUTE_REASONS:
            raise ValidationFailed(f"reason_code must be one of {', '.join(ref.REROUTE_REASONS)}",
                                   code="invalid_reason_code")
    if action == "assign_wave" and "wave_id" not in body:
        raise ValidationFailed("wave_id is required (null clears the wave)", code="wave_required")
    return action, int(ev)


def _run(conn, actor: Actor, req: dict, action: str, body: dict, expected_version: int | None, now: dt.datetime,
         *, check_version: bool = True) -> _Act:
    repo = PgRepo(conn)
    steps = repo.steps_for(req["request_id"])
    step = perms.active_step(steps)
    state_ok = perms.state_allows(action, req, step)
    override = False
    if state_ok:
        cmts = repo.comments_for(req["request_id"]) if action == "provide_info" else []
        allowed, override = perms.permission(action, actor, req, step, repo.people_map(), cmts)
        if not allowed:
            raise Forbidden(f"{actor.email} may not {action.replace('_', ' ')} {req['request_id']} in its current state",
                            extra={"action": action})
    if check_version and expected_version != int(req["version"]):
        raise Conflict(f"{req['request_id']} changed since you loaded it (version {req['version']}, you sent "
                       f"{expected_version}) — reload and retry", code="version_conflict",
                       extra={"current_version": int(req["version"])})
    if not state_ok:
        raise Conflict(f"cannot {action.replace('_', ' ')} {req['request_id']} while it is {req['status']}"
                       + (f" (step {step['stage']} {step['status']})" if step else ""), code="invalid_transition",
                       extra={"status": req["status"], "step_status": step["status"] if step else None})
    if override:
        _need_reason(body.get("reason"), f"{action.replace('_', ' ')} on the assignee's behalf (override)")
    a = _Act(conn, actor, req, repo, body, now, override)
    before = {"status": req["status"], "current_stage": req.get("current_stage"), "version": int(req["version"]),
              "wave_id": req.get("wave_id"),
              "step": {"stage": step["stage"], "status": step["status"], "assignee": step["assignee_email"]} if step else None}
    HANDLERS[action](a)
    _bump(conn, req["request_id"], now, **a.fields)
    stage = a.payload.get("stage") or (step["stage"] if step else None)
    feed.insert_event(conn, occurred_at=now, request_id=req["request_id"], actor=actor.email, real_user=actor.real_email,
                      kind=action, summary_text=feed.summary(action, name_of(actor.email, a.people), req["request_id"],
                                                             stage=stage, extra=a.extra),
                      payload={"action": action, "from_status": req["status"],
                               "to_status": a.fields.get("status", req["status"]), **a.payload})
    audit.record(conn, actor.email, f"request.{action}", "transfer_request", req["request_id"], before=before,
                 after={"status": a.fields.get("status", req["status"]), "version": int(req["version"]) + 1,
                        **{k: v for k, v in a.payload.items() if k not in ("routing",)}},
                 reason=a.audit_reason or _text(body.get("reason")) or _text(body.get("note")),
                 real_user=actor.real_email)
    return a


def perform(actor: Actor, request_id: str, body: dict[str, Any], idempotency_key: str | None = None) -> dict:
    """``POST /api/requests/{id}/actions`` → ``RequestDetail``."""
    action, expected = validate_action(body)
    key = receipts.validate_key(idempotency_key)
    with writes.transaction() as conn:
        if actor.anonymous:
            raise Forbidden("sign in to act on requests")
        req = _lock(conn, request_id)
        replay = receipts.replay(conn, key, request_id, action, actor.email)
        if replay is not None:
            return replay
        now = clock.now()
        _run(conn, actor, req, action, body, expected, now)
        out = _detail(conn, request_id, actor, now)
        receipts.record(conn, key, request_id, action, actor.email, out)
        return out


# ---------------------------------------------------------------------------------------------- create / edit

def _int(value: Any, what: str) -> int:
    if isinstance(value, bool):
        raise ValidationFailed(f"{what} must be a whole number")
    try:
        n = int(value)
    except (TypeError, ValueError):
        raise ValidationFailed(f"{what} must be a whole number") from None
    if n <= 0:
        raise ValidationFailed(f"{what} must be greater than zero")
    return n


def _priority(value: Any) -> str:
    p = (value or "").strip().upper() if isinstance(value, str) else ""
    if p not in ref.PRIORITIES:
        raise ValidationFailed(f"priority must be one of {', '.join(ref.PRIORITIES)}", code="invalid_priority")
    return p


def _date(value: Any, what: str) -> dt.date | None:
    if value in (None, ""):
        return None
    d = parse_date(value)
    if d is None:
        raise ValidationFailed(f"{what} must be an ISO date (YYYY-MM-DD)")
    return d


def _fields_from_opportunity(opp: dict, quantity: int | None) -> dict[str, Any]:
    units = int(opp["transferable_units"])
    q = units if quantity is None else quantity
    if q > units:
        raise ValidationFailed(f"quantity can be at most the {units} transferable units of {opp['opportunity_id']}",
                               code="quantity_too_high")
    f = q / units if units else 1.0
    return {"opportunity_id": opp["opportunity_id"], "sku": opp["sku"], "product_name": opp["product_name"],
            "franchise": opp["franchise"], "product_family": opp.get("product_family") or "",
            "source_location": opp["source_location"], "source_region": opp["source_region"],
            "dest_location": opp["dest_location"], "dest_region": opp["dest_region"], "quantity": q,
            "unit_cost_usd": round(float(opp["unit_cost_usd"]), 2), "value_usd": round(float(opp["value_usd"]) * f, 2),
            "freight_est_usd": round(float(opp["freight_est_usd"]) * f, 2),
            "duty_est_usd": round(float(opp["duty_est_usd"]) * f, 2),
            "write_off_avoided_usd": round(float(opp["write_off_avoided_usd"]) * f, 2),
            "net_benefit_usd": round(float(opp["net_benefit_usd"]) * f, 2),
            "months_to_expiry": opp.get("months_to_expiry"), "registered_in_dest": bool(opp.get("registered_in_dest", True)),
            "export_control": opp.get("export_control") or "EAR99", "manual": False}


def create_request(actor: Actor, body: dict[str, Any], idempotency_key: str | None = None) -> dict:
    """``POST /api/requests`` → ``RequestDetail`` (201); ``submit: true`` submits in the same transaction."""
    priority = _priority(body.get("priority"))
    justification = _text(body.get("justification"))
    if not justification:
        raise ValidationFailed("justification is required — say why the move is needed", code="justification_required")
    need_by = _date(body.get("need_by_date"), "need_by_date")
    quantity = _int(body["quantity"], "quantity") if body.get("quantity") is not None else None
    opp_id = _text(body.get("opportunity_id")) or None
    wave_id = _text(body.get("wave_id")) or None
    key = receipts.validate_key(idempotency_key)
    if opp_id:
        opp, _ = lakehouse.opportunity(opp_id)
        if opp is None:
            raise ValidationFailed(f"unknown opportunity {opp_id}", code="unknown_opportunity")
        fields = _fields_from_opportunity(opp, quantity)
    else:
        sku = _text(body.get("sku"))
        src = _text(body.get("source_location")).upper()
        dst = _text(body.get("dest_location")).upper()
        if not (sku and src and dst and quantity):
            raise ValidationFailed("a manual request needs sku, source_location, dest_location and quantity "
                                   "(or an opportunity_id)", code="manual_fields_required")
        if src == dst:
            raise ValidationFailed("source and destination must differ", code="same_location")
        locs = lakehouse.locations()
        if src not in locs or dst not in locs:
            raise ValidationFailed("source_location and dest_location must be known locations (GET /api/reference)",
                                   code="unknown_location")
        cost, _ = lakehouse.manual_costing(sku, src, dst, quantity)
        if cost is None:
            raise ValidationFailed(f"unknown SKU {sku} (not in the gold excess / opportunity data)", code="unknown_sku")
        fields = {k: cost[k] for k in ("sku", "product_name", "franchise", "product_family", "source_region",
                                        "dest_region", "unit_cost_usd", "value_usd", "freight_est_usd", "duty_est_usd",
                                        "write_off_avoided_usd", "net_benefit_usd", "months_to_expiry",
                                        "registered_in_dest", "export_control")}
        fields.update(opportunity_id=None, source_location=src, dest_location=dst, quantity=quantity, manual=True)
    title = _text(body.get("title"))[:200] or f"{fields['product_name']} · {fields['source_location']} → {fields['dest_location']}"
    with writes.transaction() as conn:
        repo = PgRepo(conn)
        people = repo.people_map()
        me = people.get(actor.email)
        if actor.anonymous or me is None or not me.get("active"):
            raise Forbidden("only active people in the app's directory can raise requests — act as a demo persona or "
                            "ask an admin to add you", code="not_in_directory")
        replay = receipts.replay(conn, key, None, "create", actor.email)
        if replay is not None:
            return replay
        if fields["opportunity_id"]:
            dup = conn.execute(sql.SQL("SELECT request_id, status FROM {} WHERE opportunity_id = %s AND status NOT IN "
                                       "('REJECTED', 'CANCELLED')").format(_t("transfer_request")),
                               (fields["opportunity_id"],)).fetchone()
            if dup:
                raise Conflict(f"{fields['opportunity_id']} already has a live request ({dup[0]}, {dup[1]})",
                               code="duplicate", extra={"request_id": dup[0], "request_status": dup[1]})
        if wave_id:
            w = conn.execute(sql.SQL("SELECT status FROM {} WHERE wave_id = %s").format(_t("transfer_wave")),
                             (wave_id,)).fetchone()
            if w is None:
                raise ValidationFailed(f"no wave {wave_id}", code="invalid_wave")
            if w[0] == "CLOSED":
                raise Conflict("that wave is closed", code="wave_closed")
        n = conn.execute(sql.SQL("SELECT nextval({}::regclass)").format(
            sql.Literal(f'"{get_settings().app_schema}".transfer_request_seq'))).fetchone()[0]
        rid = f"XFER-{int(n):05d}"
        now = clock.now()
        tags = request_tags(fields.get("months_to_expiry"), fields.get("export_control"),
                            bool(fields.get("registered_in_dest", True)), bool(fields.get("manual")))
        conn.execute(sql.SQL(
            "INSERT INTO {} (request_id, title, opportunity_id, sku, product_name, franchise, product_family, "
            "source_location, source_region, dest_location, dest_region, quantity, unit_cost_usd, value_usd, "
            "freight_est_usd, duty_est_usd, write_off_avoided_usd, net_benefit_usd, months_to_expiry, registered_in_dest, "
            "export_control, priority, need_by_date, justification, status, wave_id, requester_email, created_at, "
            "updated_at, version, tags) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, "
            "%s, %s, %s, %s, %s, %s, 'DRAFT', %s, %s, %s, %s, 1, %s)").format(_t("transfer_request")),
            (rid, title, fields["opportunity_id"], fields["sku"], fields["product_name"], fields["franchise"],
             fields["product_family"], fields["source_location"], fields["source_region"], fields["dest_location"],
             fields["dest_region"], fields["quantity"], fields["unit_cost_usd"], fields["value_usd"],
             fields["freight_est_usd"], fields["duty_est_usd"], fields["write_off_avoided_usd"],
             fields["net_benefit_usd"], fields.get("months_to_expiry"), bool(fields.get("registered_in_dest", True)),
             fields.get("export_control") or "EAR99", priority, need_by, justification[:4000], wave_id, actor.email,
             now, now, tags))
        feed.insert_event(conn, occurred_at=now, request_id=rid, actor=actor.email, real_user=actor.real_email,
                          kind="create", summary_text=feed.summary("create", name_of(actor.email, people), rid,
                                                                   extra=title),
                          payload={"opportunity_id": fields["opportunity_id"], "manual": bool(fields.get("manual")),
                                   "quantity": fields["quantity"], "value_usd": fields["value_usd"]})
        if wave_id:
            feed.insert_event(conn, occurred_at=now, request_id=rid, actor=actor.email, real_user=actor.real_email,
                              kind="assign_wave", summary_text=feed.summary("assign_wave", name_of(actor.email, people), rid),
                              payload={"from": None, "to": wave_id})
        audit.record(conn, actor.email, "request.create", "transfer_request", rid,
                     after={k: v for k, v in fields.items() if k != "manual"} | {"priority": priority, "wave_id": wave_id},
                     reason=justification[:500], real_user=actor.real_email)
        if body.get("submit"):
            req = _lock(conn, rid)
            _run(conn, actor, req, "submit", {}, None, now, check_version=False)
        out = _detail(conn, rid, actor, now)
        receipts.record(conn, key, None, "create", actor.email, out)
        return out


def update_request(actor: Actor, request_id: str, body: dict[str, Any]) -> dict:
    """``PATCH /api/requests/{id}`` (DRAFT only) → ``RequestDetail``."""
    ev = body.get("expected_version")
    if isinstance(ev, bool) or ev is None:
        raise ValidationFailed("expected_version is required", code="expected_version_required")
    try:
        expected = int(ev)
    except (TypeError, ValueError):
        raise ValidationFailed("expected_version is required", code="expected_version_required") from None
    changes: dict[str, Any] = {}
    if body.get("title") is not None:
        t = _text(body["title"])
        if not t:
            raise ValidationFailed("title cannot be empty")
        changes["title"] = t[:200]
    if body.get("justification") is not None:
        j = _text(body["justification"])
        if not j:
            raise ValidationFailed("justification cannot be empty")
        changes["justification"] = j[:4000]
    if body.get("priority") is not None:
        changes["priority"] = _priority(body["priority"])
    if "need_by_date" in body:
        changes["need_by_date"] = _date(body.get("need_by_date"), "need_by_date")
    quantity = _int(body["quantity"], "quantity") if body.get("quantity") is not None else None
    if not changes and quantity is None:
        raise ValidationFailed("nothing to change (title, quantity, justification, priority, need_by_date)")
    with writes.transaction() as conn:
        req = _lock(conn, request_id)
        if not (perms.is_requester(actor, req) or perms.coordinates(actor)):
            raise Forbidden("only the requester or a coordinator can edit a draft")
        if expected != int(req["version"]):
            raise Conflict(f"{request_id} changed since you loaded it — reload and retry", code="version_conflict",
                           extra={"current_version": int(req["version"])})
        if req["status"] != "DRAFT":
            raise Conflict(f"only drafts can be edited ({request_id} is {req['status']})", code="invalid_transition",
                           extra={"status": req["status"]})
        if quantity is not None and quantity != int(req["quantity"]):
            if req.get("opportunity_id"):
                opp, _ = lakehouse.opportunity(req["opportunity_id"])
                if opp is not None and quantity > int(opp["transferable_units"]):
                    raise ValidationFailed(f"quantity can be at most the {int(opp['transferable_units'])} transferable "
                                           f"units of {req['opportunity_id']}", code="quantity_too_high")
            f = quantity / int(req["quantity"])
            changes.update(quantity=quantity, value_usd=round(float(req["unit_cost_usd"]) * quantity, 2),
                           freight_est_usd=round(float(req["freight_est_usd"]) * f, 2),
                           duty_est_usd=round(float(req["duty_est_usd"]) * f, 2),
                           write_off_avoided_usd=round(float(req["write_off_avoided_usd"]) * f, 2))
            changes["net_benefit_usd"] = round(changes["write_off_avoided_usd"] - changes["freight_est_usd"]
                                               - changes["duty_est_usd"], 2)
        now = clock.now()
        before = {k: req.get(k) for k in changes}
        _bump(conn, request_id, now, **changes)
        people = PgRepo(conn).people_map()
        feed.insert_event(conn, occurred_at=now, request_id=request_id, actor=actor.email, real_user=actor.real_email,
                          kind="edit", summary_text=feed.summary("edit", name_of(actor.email, people), request_id),
                          payload={"fields": sorted(changes)})
        audit.record(conn, actor.email, "request.edit", "transfer_request", request_id, before=before, after=changes,
                     real_user=actor.real_email)
        return _detail(conn, request_id, actor, now)
