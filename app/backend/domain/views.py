"""Serialisers: repository rows → the JSON shapes of ``frontend/src/lib/types.ts`` (Person refs, ApprovalStep,
RequestSummary, BoardCard, RequestDetail, Comment/Thread, ActivityEvent, RerouteEvent, SapOrder, Notification).

Every value goes through ``num``/``ts``/``day`` so a Postgres row (Decimal, tz-aware datetime) and a synthetic row
(float, datetime) serialise identically.
"""
from __future__ import annotations

import datetime as dt
import decimal
from typing import Any

from backend.core.config import get_settings
from backend.core.identity import Actor
from backend.core.jsonutil import clean, iso_ts, parse_date
from backend.domain import clock, perms
from backend.domain import reference as ref
from backend.domain.people import person_ref


def num(v: Any) -> float:
    if v is None:
        return 0.0
    if isinstance(v, decimal.Decimal):
        return float(v)
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def opt_num(v: Any) -> float | None:
    return None if v is None else num(v)


def ts(v: Any) -> str | None:
    if v is None:
        return None
    if isinstance(v, dt.datetime):
        return iso_ts(v)
    return clean(v)


def day(v: Any) -> str | None:
    d = parse_date(v)
    return d.isoformat() if d else None


class Ctx:
    """Per-request view context: one repo, one clock reading, memoised lookups."""

    def __init__(self, repo, now: dt.datetime | None = None) -> None:
        self.repo = repo
        self.now = now or clock.now()
        self.today = self.now.date()
        self.people = repo.people_map()
        self._steps: dict[str, list[dict]] | None = None
        self._stats: dict[str, dict[str, int]] | None = None
        self._sap: dict[str, dict] | None = None

    @property
    def source(self) -> str:
        return self.repo.source

    def steps(self, request_id: str) -> list[dict]:
        if self._steps is None:
            self._steps = self.repo.steps_by_request()
        return self._steps.get(request_id, [])

    def stats(self, request_id: str) -> dict[str, int]:
        if self._stats is None:
            self._stats = self.repo.comment_stats()
        return self._stats.get(request_id, {"count": 0, "open_questions": 0})

    def sap(self, request_id: str) -> dict | None:
        if self._sap is None:
            self._sap = self.repo.sap_by_request()
        return self._sap.get(request_id)

    def ref(self, email: str | None) -> dict | None:
        return person_ref(email, self.people)


# ---------------------------------------------------------------------------------------------- SLA

def sla_of(step: dict | None, now: dt.datetime) -> tuple[str, float | None]:
    """→ (sla_state, sla_used) per CONTRACT §4: ok < 75 % ≤ warning; breached past due while PENDING; paused while
    INFO_REQUESTED; none otherwise."""
    if not step or step.get("status") not in ref.ACTIVE_STEP or step.get("sla_due_at") is None:
        return "none", None
    total = max(1.0, float(step.get("sla_hours") or 1) * 3600.0)
    due = clock.as_utc(step["sla_due_at"])
    start = due - dt.timedelta(seconds=total)  # type: ignore[operator]
    if step.get("status") == "INFO_REQUESTED":
        paused = clock.as_utc(step.get("sla_paused_at")) or now
        return "paused", round(max(0.0, (paused - start).total_seconds() / total), 3)
    used = round(max(0.0, (now - start).total_seconds() / total), 3)
    if now > due:  # type: ignore[operator]
        return "breached", used
    return ("warning" if used >= 0.75 else "ok"), used


def step_out(s: dict, ctx: Ctx) -> dict[str, Any]:
    state, used = sla_of(s, ctx.now)
    return {"step_id": int(s["step_id"]), "stage": s["stage"], "seq": int(s["seq"]),
            "assignee": ctx.ref(s["assignee_email"]), "original_assignee_email": s.get("original_assignee_email"),
            "assigned_via": s["assigned_via"], "rule_id": s.get("rule_id"),
            "rule_version": int(s["rule_version"]) if s.get("rule_version") is not None else None,
            "routing_warnings": list(s.get("routing_warnings") or []), "status": s["status"],
            "sla_hours": int(s["sla_hours"]), "activated_at": ts(s.get("activated_at")),
            "sla_due_at": ts(s.get("sla_due_at")), "sla_state": state, "sla_used": used,
            "decided_at": ts(s.get("decided_at")), "decided_by": s.get("decided_by"),
            "decision_note": s.get("decision_note"), "override": bool(s.get("override"))}


# ---------------------------------------------------------------------------------------------- requests

def column_entered_at(req: dict, steps: list[dict], sap: dict | None) -> dt.datetime | None:
    col = ref.column_of(req["status"], req.get("current_stage"))
    if col in ("FINANCE", "TRADE", "IBP"):
        act = perms.active_step(steps)
        return clock.as_utc(act.get("activated_at")) if act else clock.as_utc(req.get("submitted_at"))
    if col == "DRAFT":
        return clock.as_utc(req.get("created_at"))
    if col == "READY_FOR_SAP":
        return clock.as_utc(req.get("approved_at"))
    if col == "EXECUTION":
        return clock.as_utc((sap or {}).get("created_at")) or clock.as_utc(req.get("approved_at"))
    return clock.as_utc(req.get("completed_at")) or clock.as_utc(req.get("updated_at"))


def summary_out(req: dict, ctx: Ctx) -> dict[str, Any]:
    steps = ctx.steps(req["request_id"])
    act = perms.active_step(steps)
    state, _ = sla_of(act, ctx.now)
    stats = ctx.stats(req["request_id"])
    return {"request_id": req["request_id"], "title": req["title"], "opportunity_id": req.get("opportunity_id"),
            "sku": req["sku"], "product_name": req["product_name"], "franchise": req["franchise"],
            "source_location": req["source_location"], "source_region": req["source_region"],
            "dest_location": req["dest_location"], "dest_region": req["dest_region"], "quantity": int(req["quantity"]),
            "value_usd": num(req["value_usd"]), "net_benefit_usd": num(req.get("net_benefit_usd")),
            "priority": req["priority"], "status": req["status"],
            "column": ref.column_of(req["status"], req.get("current_stage")), "current_stage": req.get("current_stage"),
            "current_assignee": ctx.ref(act["assignee_email"]) if act else None, "sla_state": state,
            "sla_due_at": ts(act.get("sla_due_at")) if act else None, "wave_id": req.get("wave_id"),
            "requester": ctx.ref(req["requester_email"]), "created_at": ts(req["created_at"]),
            "submitted_at": ts(req.get("submitted_at")), "updated_at": ts(req["updated_at"]),
            "version": int(req["version"]), "comment_count": int(stats["count"]),
            "open_questions": int(stats["open_questions"]),
            "routing_warnings": list(act.get("routing_warnings") or []) if act else [],
            "tags": list(req.get("tags") or [])}


def card_out(req: dict, ctx: Ctx) -> dict[str, Any]:
    out = summary_out(req, ctx)
    steps = ctx.steps(req["request_id"])
    out["stages_done"] = sum(1 for s in steps if s.get("status") == "APPROVED")
    entered = column_entered_at(req, steps, ctx.sap(req["request_id"]))
    out["days_in_column"] = round(max(0.0, (ctx.now - entered).total_seconds() / 86400.0), 1) if entered else 0.0
    return out


def comment_out(c: dict, ctx: Ctx) -> dict[str, Any]:
    return {"comment_id": int(c["comment_id"]), "request_id": c["request_id"],
            "parent_id": int(c["parent_id"]) if c.get("parent_id") is not None else None,
            "thread_id": int(c.get("thread_id") or c["comment_id"]), "author": ctx.ref(c["author_email"]),
            "real_user": c.get("real_user"), "body": c["body"], "kind": c["kind"], "stage": c.get("stage"),
            "mentions": list(c.get("mentions") or []), "resolved": bool(c.get("resolved")),
            "resolved_by": c.get("resolved_by"), "resolved_at": ts(c.get("resolved_at")),
            "created_at": ts(c["created_at"]), "edited_at": ts(c.get("edited_at"))}


def threads_out(comments: list[dict], ctx: Ctx) -> list[dict[str, Any]]:
    roots: dict[int, dict] = {}
    replies: dict[int, list[dict]] = {}
    for c in comments:
        tid = int(c.get("thread_id") or c["comment_id"])
        if c.get("parent_id") is None and tid == int(c["comment_id"]):
            roots[tid] = c
        else:
            replies.setdefault(tid, []).append(c)
    out = []
    for tid, root in sorted(roots.items(), key=lambda kv: (ts(kv[1]["created_at"]) or "", kv[0])):
        rs = sorted(replies.get(tid, []), key=lambda c: (ts(c["created_at"]) or "", int(c["comment_id"])))
        out.append({"root": comment_out(root, ctx), "replies": [comment_out(c, ctx) for c in rs]})
    return out


def activity_out(e: dict, people: dict[str, dict]) -> dict[str, Any]:
    payload = e.get("payload")
    return {"event_id": int(e["event_id"]), "occurred_at": ts(e["occurred_at"]), "request_id": e.get("request_id"),
            "actor": person_ref(e.get("actor_email") or "system", people), "real_user": e.get("real_user"),
            "kind": e["kind"], "summary": e["summary"], "payload": clean(payload) if payload is not None else None}


NO_RULE_REF = {"email": "", "display_name": "No matching rule", "title": "Routing gap", "avatar_hue": 0}


def reroute_out(e: dict, people: dict[str, dict]) -> dict[str, Any]:
    return {"reroute_id": int(e["reroute_id"]), "request_id": e["request_id"], "stage": e["stage"],
            "from": person_ref(e["from_email"], people) if e.get("from_email") else dict(NO_RULE_REF),
            "to": person_ref(e["to_email"], people), "reason_code": e["reason_code"],
            "reason_text": e.get("reason_text") or "", "rule_id": e.get("rule_id"), "actor": e["actor"],
            "created_at": ts(e["created_at"]), "auto": bool(e.get("auto"))}


def sap_out(o: dict | None) -> dict[str, Any] | None:
    if not o:
        return None
    return {"sto_number": o["sto_number"], "doc_type": o.get("doc_type") or "UB",
            "supplying_plant": o["supplying_plant"], "receiving_plant": o["receiving_plant"], "sku": o["sku"],
            "quantity": int(o["quantity"]), "status": o["status"], "created_by": o["created_by"],
            "created_at": ts(o["created_at"]), "goods_issued_at": ts(o.get("goods_issued_at")),
            "goods_received_at": ts(o.get("goods_received_at")), "simulated": bool(o.get("simulated", True))}


def notification_out(n: dict, people: dict[str, dict]) -> dict[str, Any]:
    return {"notification_id": int(n["notification_id"]), "recipient_email": n["recipient_email"],
            "request_id": n.get("request_id"), "kind": n["kind"], "title": n["title"], "body": n.get("body") or "",
            "actor": person_ref(n["actor_email"], people) if n.get("actor_email") else None,
            "created_at": ts(n["created_at"]), "read_at": ts(n.get("read_at"))}


def detail_out(req: dict, ctx: Ctx, actor: Actor, *, opportunity: dict | None = None,
               read_only: bool | None = None) -> dict[str, Any]:
    """``RequestDetail``; ``allowed_actions`` is empty in kiosk mode and on the read-only synthetic view."""
    rid = req["request_id"]
    out = summary_out(req, ctx)
    steps = ctx.steps(rid) or ctx.repo.steps_for(rid)
    comments = ctx.repo.comments_for(rid)
    if read_only is None:
        read_only = ctx.source != "lakebase" or get_settings().kiosk
    out.update({
        "product_family": req.get("product_family") or "", "unit_cost_usd": num(req.get("unit_cost_usd")),
        "freight_est_usd": num(req.get("freight_est_usd")), "duty_est_usd": num(req.get("duty_est_usd")),
        "write_off_avoided_usd": num(req.get("write_off_avoided_usd")),
        "months_to_expiry": opt_num(req.get("months_to_expiry")),
        "registered_in_dest": bool(req.get("registered_in_dest", True)),
        "export_control": req.get("export_control") or "EAR99", "need_by_date": day(req.get("need_by_date")),
        "justification": req.get("justification") or "", "approved_at": ts(req.get("approved_at")),
        "completed_at": ts(req.get("completed_at")),
        "steps": [step_out(s, ctx) for s in steps],
        "threads": threads_out(comments, ctx),
        "activity": [activity_out(e, ctx.people) for e in ctx.repo.activity(request_id=rid, newest_first=True, limit=200)],
        "reroutes": [reroute_out(e, ctx.people) for e in ctx.repo.reroutes(rid)],
        "sap_order": sap_out(ctx.sap(rid)),
        "allowed_actions": [] if read_only else perms.allowed_actions(actor, req, steps, ctx.people, comments, ctx.now),
        "opportunity": opportunity_payload(opportunity, req),
    })
    return out


def opportunity_payload(opp: dict | None, req: dict | None = None) -> dict[str, Any] | None:
    if not opp:
        return None
    o = dict(opp)
    if req is not None:
        o["request_id"] = req["request_id"]
        o["request_status"] = req["status"]
    else:
        o.setdefault("request_id", None)
        o.setdefault("request_status", None)
    return o
