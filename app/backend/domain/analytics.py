"""Workflow read views: board columns, request lists, the command-center overview, the inbox and the live feed.
All of them compute from a repository (``repo.workflow_read``) so the Lakebase and synthetic tiers answer alike."""
from __future__ import annotations

import datetime as dt
from typing import Any

from backend.core.identity import Actor
from backend.domain import clock, perms
from backend.domain import reference as ref
from backend.domain.views import Ctx, activity_out, card_out, notification_out, num, sla_of, step_out, summary_out

SLA_ORDER = {"breached": 0, "warning": 1, "paused": 2, "ok": 3, "none": 4}


def _match_q(r: dict, q: str) -> bool:
    q = q.lower()
    return any(q in str(r.get(c) or "").lower() for c in ("request_id", "title", "sku", "product_name", "opportunity_id",
                                                           "source_location", "dest_location", "franchise"))


def _assignee(ctx: Ctx, r: dict) -> str | None:
    act = perms.active_step(ctx.steps(r["request_id"]))
    return act["assignee_email"] if act else None


def filter_requests(ctx: Ctx, *, wave_id: str | None = None, franchise: str | None = None, region: str | None = None,
                    mine: bool = False, q: str | None = None, me: str | None = None, status: str | None = None,
                    stage: str | None = None, assignee: str | None = None) -> list[dict]:
    rows = ctx.repo.requests()
    if wave_id:
        rows = [r for r in rows if (r.get("wave_id") or None) == (None if wave_id in ("backlog", "none") else wave_id)]
    if franchise:
        rows = [r for r in rows if r["franchise"] == franchise]
    if region:
        rows = [r for r in rows if region in (r["source_region"], r["dest_region"])]
    if status:
        wanted = {s.strip().upper() for s in status.split(",") if s.strip()}
        rows = [r for r in rows if r["status"] in wanted]
    if stage:
        rows = [r for r in rows if r.get("current_stage") == stage.upper() and r["status"] == "IN_REVIEW"]
    if assignee:
        who = me if assignee == "me" else assignee.lower()
        rows = [r for r in rows if _assignee(ctx, r) == who]
    if mine and me:
        rows = [r for r in rows if r["requester_email"] == me or _assignee(ctx, r) == me]
    if q:
        rows = [r for r in rows if _match_q(r, q)]
    return rows


def _card_key(c: dict) -> tuple:
    return (-ref.PRIORITY_RANK.get(c["priority"], 0), SLA_ORDER.get(c["sla_state"], 9), -c["days_in_column"],
            c["request_id"])


def board_view(repo, actor: Actor, **filters: Any) -> dict[str, Any]:
    ctx = Ctx(repo)
    rows = filter_requests(ctx, me=actor.email, **filters)
    cards: dict[str, list[dict]] = {c: [] for c, _, _ in ref.COLUMNS}
    for r in rows:
        card = card_out(r, ctx)
        cards[card["column"]].append(card)
    columns = []
    for cid, label, stage in ref.COLUMNS:
        cs = sorted(cards[cid], key=_card_key)
        if cid in ("DONE", "CLOSED"):
            cs = sorted(cards[cid], key=lambda c: (c["days_in_column"], c["request_id"]))
        columns.append({"id": cid, "label": label, "stage": stage, "cards": cs, "count": len(cs),
                        "value_usd": round(sum(c["value_usd"] for c in cs), 2)})
    return {"columns": columns, "totals": {"count": len(rows), "value_usd": round(sum(num(r["value_usd"]) for r in rows), 2)}}


def requests_view(repo, actor: Actor, *, status: str | None = None, stage: str | None = None,
                  assignee: str | None = None, q: str | None = None, limit: int | None = None) -> list[dict]:
    ctx = Ctx(repo)
    rows = filter_requests(ctx, status=status, stage=stage, assignee=assignee, q=q, me=actor.email)
    rows = sorted(rows, key=lambda r: (str(r["updated_at"])), reverse=True)
    out = [summary_out(r, ctx) for r in rows]
    out.sort(key=lambda s: s["updated_at"] or "", reverse=True)
    return out[: limit] if limit else out


# ---------------------------------------------------------------------------------------------- overview

def overview_view(repo, gold: dict[str, Any]) -> dict[str, Any]:
    """``gold``: ``{"lanes": [...], "monthly": [...], "summary": {...}, "opportunities": [...]}`` from the tiered reader."""
    ctx = Ctx(repo)
    now = ctx.now
    reqs = repo.requests()
    open_reqs = [r for r in reqs if r["status"] in ref.OPEN_STATUSES]
    active_steps = []
    for r in reqs:
        if r["status"] != "IN_REVIEW":
            continue
        act = perms.active_step(ctx.steps(r["request_id"]))
        if act:
            active_steps.append(act)
    breaches = sum(1 for s in active_steps if sla_of(s, now)[0] == "breached")
    approved = [r for r in reqs if r.get("approved_at") and r.get("submitted_at")]
    cycles = [(clock.as_utc(r["approved_at"]) - clock.as_utc(r["submitted_at"])).total_seconds() / 86400  # type: ignore[operator]
              for r in approved]
    reroutes = repo.reroutes()
    in_30 = now - dt.timedelta(days=30)
    kpis = {
        "open_requests": len(open_reqs),
        "in_review_value_usd": round(sum(num(r["value_usd"]) for r in reqs if r["status"] == "IN_REVIEW"), 2),
        "ready_for_sap": sum(1 for r in reqs if r["status"] == "READY_FOR_SAP"),
        "in_execution": sum(1 for r in reqs if r["status"] in ("SAP_POSTED", "IN_TRANSIT")),
        "completed_30d": sum(1 for r in reqs if r["status"] == "RECEIVED" and r.get("completed_at")
                             and clock.as_utc(r["completed_at"]) >= in_30),  # type: ignore[operator]
        "avg_cycle_days_app": round(sum(cycles) / len(cycles), 2) if cycles else None,
        "legacy_avg_cycle_days": float((gold.get("summary") or {}).get("avg_cycle_days") or 0.0),
        "sla_breaches": breaches,
        "info_requests_open": sum(1 for s in active_steps if s["status"] == "INFO_REQUESTED"),
        "auto_corrections": sum(1 for e in reroutes if e.get("auto")),
        "manual_reroutes": sum(1 for e in reroutes if not e.get("auto")),
        "net_benefit_in_flight_usd": round(sum(num(r.get("net_benefit_usd")) for r in open_reqs if r["status"] != "DRAFT"), 2),
    }
    funnel = []
    for cid, label, _stage in ref.COLUMNS:
        rs = [r for r in reqs if ref.column_of(r["status"], r.get("current_stage")) == cid]
        funnel.append({"column": cid, "label": label, "count": len(rs), "value_usd": round(sum(num(r["value_usd"]) for r in rs), 2)})
    aging = []
    for stage in ref.STAGES:
        ss = [s for s in active_steps if s["stage"] == stage]
        hours = [max(0.0, (now - clock.as_utc(s["activated_at"])).total_seconds() / 3600) for s in ss  # type: ignore[operator]
                 if s.get("activated_at")]
        aging.append({"stage": stage, "open": len(ss), "avg_hours_in_stage": round(sum(hours) / len(hours), 1) if hours else 0.0,
                      "breached": sum(1 for s in ss if sla_of(s, now)[0] == "breached")})
    app_by_month: dict[str, list[float]] = {}
    for r, c in zip(approved, cycles):
        m = clock.as_utc(r["approved_at"]).strftime("%Y-%m-01")  # type: ignore[union-attr]
        app_by_month.setdefault(m, []).append(c)
    trend: dict[str, dict[str, Any]] = {}
    for row in gold.get("monthly") or []:
        m = str(row.get("month"))[:10]
        trend[m] = {"month": m, "legacy_avg_days": row.get("avg_cycle_days"), "app_avg_days": None}
    for m, cs in app_by_month.items():
        trend.setdefault(m, {"month": m, "legacy_avg_days": None, "app_avg_days": None})
        trend[m]["app_avg_days"] = round(sum(cs) / len(cs), 2)
    recent = [activity_out(e, ctx.people) for e in repo.activity(newest_first=True, limit=10)]
    return {"kpis": kpis, "funnel": funnel, "stage_aging": aging,
            "cycle_trend": [trend[k] for k in sorted(trend)], "lanes": gold.get("lanes") or [],
            "recent_activity": recent, "top_opportunities": gold.get("opportunities") or []}


def live_requests_by_opportunity(repo) -> dict[str, dict]:
    """``{opportunity_id: request}`` for requests that are still live (not rejected / cancelled)."""
    out: dict[str, dict] = {}
    for r in repo.requests():
        if r.get("opportunity_id") and r["status"] not in ref.LIVE_EXCLUDED:
            out[r["opportunity_id"]] = r
    return out


# ---------------------------------------------------------------------------------------------- inbox

def _reason(step: dict, ctx: Ctx, me: str) -> str:
    stage = ref.stage_label(step["stage"])
    via = step["assigned_via"]
    orig = ctx.people.get(step.get("original_assignee_email") or "") or {}
    if step["assignee_email"] != me:
        return f"{stage} approval — you are the delegate of {ctx.ref(step['assignee_email'])['display_name']}"  # type: ignore[index]
    why = {"rule": f"assigned by {step.get('rule_id')}",
           "delegate_ooo": f"you cover for {orig.get('display_name', 'the approver')} (out of office)",
           "backup_inactive": f"backup for {orig.get('display_name', 'an inactive approver')} ({step.get('rule_id')})",
           "fallback_queue": "CoE routing queue — no rule matched",
           "reroute": f"rerouted to you from {orig.get('display_name', 'another approver')}",
           "override": "assigned by a coordinator"}.get(via, via)
    state, _ = sla_of(step, ctx.now)
    sla = {"breached": " · SLA breached", "warning": " · SLA at risk", "paused": " · waiting for information"}.get(state, "")
    return f"{stage} approval — {why}{sla}"


def inbox_view(repo, actor: Actor) -> dict[str, Any]:
    ctx = Ctx(repo)
    me = actor.email
    approvals, infos = [], []
    comments_cache: dict[str, list[dict]] = {}
    for r in repo.requests():
        if r["status"] != "IN_REVIEW":
            continue
        act = perms.active_step(ctx.steps(r["request_id"]))
        if not act:
            continue
        delegate_of = (ctx.people.get(act["assignee_email"]) or {}).get("delegate_email")
        if act["status"] == "PENDING" and me in (act["assignee_email"], delegate_of):
            approvals.append({"request": summary_out(r, ctx), "step": step_out(act, ctx), "reason": _reason(act, ctx, me)})
        elif act["status"] == "INFO_REQUESTED":
            if r["request_id"] not in comments_cache:
                comments_cache[r["request_id"]] = repo.comments_for(r["request_id"])
            mentioned = perms.mentioned_in_open_question(actor, act, comments_cache[r["request_id"]])
            if me == r["requester_email"] or mentioned:
                asker = ctx.ref(act["assignee_email"])["display_name"]  # type: ignore[index]
                infos.append({"request": summary_out(r, ctx), "step": step_out(act, ctx),
                              "reason": f"{asker} asked for information at {ref.stage_label(act['stage'])}"})
    approvals.sort(key=lambda i: (SLA_ORDER.get(i["step"]["sla_state"], 9), i["step"]["sla_due_at"] or ""))
    mentions = [notification_out(n, ctx.people) for n in repo.notifications(me, kinds=("MENTION",), limit=30)]
    return {"approvals": approvals, "info_requests": infos, "mentions": mentions,
            "counts": {"approvals": len(approvals), "info_requests": len(infos),
                       "mentions": repo.unread_count(me, kinds=("MENTION",)),
                       "breached": sum(1 for i in approvals if i["step"]["sla_state"] == "breached")}}


# ---------------------------------------------------------------------------------------------- live feed

def events_view(repo, since: int | None, limit: int) -> dict[str, Any]:
    people = repo.people_map()
    limit = max(1, min(int(limit or 100), 500))
    if since is None:
        rows = list(reversed(repo.activity(newest_first=True, limit=20)))
    else:
        rows = repo.activity(since=int(since), limit=limit)
    cursor = rows[-1]["event_id"] if rows else (since if since is not None else repo.max_event_id())
    return {"cursor": int(cursor) if cursor is not None else None,
            "events": [activity_out(e, people) for e in rows], "degraded_reason": repo.degraded_reason}
