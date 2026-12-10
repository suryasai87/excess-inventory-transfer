"""Workflow API: overview, board, requests (+ actions, comments, presence, brief), live events, inbox, notifications.

Reads never 5xx (Lakebase → the labelled synthetic view) and unknown ids are 404; writes go through
``domain.workflow`` / ``domain.comments`` and fail loudly (400 → 503 → 403 → 409)."""
from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Body, Depends, Header, Query
from fastapi.responses import JSONResponse

from backend.core.errors import NotFound
from backend.core.identity import Actor, current_actor
from backend.core.jsonutil import clean, iso_ts
from backend.core.reader import ReadResult
from backend.domain import analytics, brief, clock, comments, lakehouse, notifications, presence, rules_admin, workflow
from backend.domain.repo import workflow_read
from backend.domain.views import Ctx, detail_out, opportunity_payload
from backend.routers.common import body_dict, flag, repo_result, safe_read

log = logging.getLogger("eit.api.workflow")
router = APIRouter(prefix="/api", tags=["workflow"])

EMPTY_OVERVIEW = {"kpis": {"open_requests": 0, "in_review_value_usd": 0, "ready_for_sap": 0, "in_execution": 0,
                           "completed_30d": 0, "avg_cycle_days_app": None, "legacy_avg_cycle_days": 0,
                           "sla_breaches": 0, "info_requests_open": 0, "auto_corrections": 0, "manual_reroutes": 0,
                           "net_benefit_in_flight_usd": 0},
                  "funnel": [], "stage_aging": [], "cycle_trend": [], "lanes": [], "recent_activity": [],
                  "top_opportunities": []}


@router.get("/overview")
def overview() -> dict:
    def build() -> tuple[dict, ReadResult]:
        lanes, lres = lakehouse.lanes_view()
        base, bres = lakehouse.baseline_view()
        ores = lakehouse.opportunities_all()
        with workflow_read() as repo:
            live = analytics.live_requests_by_opportunity(repo)
            top = [opportunity_payload(o, live.get(o["opportunity_id"])) for o in ores.rows[:5]]
            data = analytics.overview_view(repo, {"lanes": lanes, "monthly": base["monthly"], "summary": base["summary"],
                                                  "opportunities": top})
            return data, repo_result(repo, lres, bres, ores)

    return safe_read(build, lambda: dict(EMPTY_OVERVIEW))


@router.get("/board")
def board(wave_id: str | None = None, franchise: str | None = None, region: str | None = None,
          mine: str | None = None, q: str | None = Query(None, max_length=120),
          actor: Actor = Depends(current_actor)) -> dict:
    def build() -> tuple[dict, ReadResult]:
        with workflow_read() as repo:
            return (analytics.board_view(repo, actor, wave_id=wave_id, franchise=franchise, region=region,
                                         mine=flag(mine), q=q), repo_result(repo))

    return safe_read(build, lambda: {"columns": [], "totals": {"count": 0, "value_usd": 0}})


@router.get("/requests")
def list_requests(status: str | None = None, stage: str | None = None, assignee: str | None = None,
                  q: str | None = Query(None, max_length=120), limit: int | None = Query(None, ge=1, le=1000),
                  actor: Actor = Depends(current_actor)) -> dict:
    def build() -> tuple[list, ReadResult]:
        with workflow_read() as repo:
            return (analytics.requests_view(repo, actor, status=status, stage=stage, assignee=assignee, q=q,
                                            limit=limit), repo_result(repo))

    return safe_read(build, list)


def _detail_view(request_id: str, actor: Actor) -> tuple[dict, ReadResult]:
    with workflow_read() as repo:
        req = repo.request(request_id)
        if req is None:
            raise NotFound(f"no transfer request {request_id}")
        opp, ores = lakehouse.opportunity(req.get("opportunity_id"))
        data = detail_out(req, Ctx(repo), actor, opportunity=opp)
        res = repo_result(repo)
    if ores is not None and ores.degraded and res.source == "lakebase":
        res.degraded_reason = f"opportunity from the {ores.source} tier ({ores.degraded_reason})"
    return data, res


@router.get("/requests/{request_id}")
def get_request(request_id: str, actor: Actor = Depends(current_actor)) -> dict:
    return safe_read(lambda: _detail_view(request_id, actor), dict)


@router.post("/requests", status_code=201)
def create_request(body: Any = Body(None), actor: Actor = Depends(current_actor),
                   idempotency_key: str | None = Header(None, alias="Idempotency-Key")) -> JSONResponse:
    return JSONResponse(clean(workflow.create_request(actor, body_dict(body), idempotency_key)), status_code=201)


@router.patch("/requests/{request_id}")
def update_request(request_id: str, body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    return workflow.update_request(actor, request_id, body_dict(body))


@router.post("/routing/preview")
def routing_preview(body: Any = Body(None)) -> dict:
    data = body_dict(body)
    with workflow_read() as repo:
        decisions = rules_admin.preview(repo, data)
        source = "lakebase" if repo.source == "lakebase" else "synthetic"
    return {"decisions": decisions, "source": source}


@router.post("/requests/{request_id}/actions")
def request_action(request_id: str, body: Any = Body(None), actor: Actor = Depends(current_actor),
                   idempotency_key: str | None = Header(None, alias="Idempotency-Key")) -> dict:
    return workflow.perform(actor, request_id, body_dict(body), idempotency_key)


@router.post("/requests/{request_id}/comments", status_code=201)
def add_comment(request_id: str, body: Any = Body(None), actor: Actor = Depends(current_actor),
                idempotency_key: str | None = Header(None, alias="Idempotency-Key")) -> JSONResponse:
    return JSONResponse(clean(comments.add_comment(actor, request_id, body_dict(body), idempotency_key)), status_code=201)


@router.patch("/comments/{comment_id}")
def update_comment(comment_id: int, body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    return comments.update_comment(actor, comment_id, body_dict(body))


_known: dict[str, Any] = {"at": 0.0, "ids": set()}


def _request_exists(request_id: str) -> bool:
    import time

    if request_id in _known["ids"] and time.time() - _known["at"] < 30:
        return True
    with workflow_read() as repo:
        exists = repo.request(request_id) is not None
        if exists:
            _known["ids"].add(request_id)
            _known["at"] = time.time()
    return exists


@router.post("/requests/{request_id}/presence")
def request_presence(request_id: str, actor: Actor = Depends(current_actor)) -> dict:
    if not _request_exists(request_id):
        raise NotFound(f"no transfer request {request_id}")
    return presence.touch(request_id, actor.email, actor.display_name or actor.email.split("@")[0])


@router.post("/requests/{request_id}/brief")
def request_brief(request_id: str, actor: Actor = Depends(current_actor)) -> dict:
    data, _ = _detail_view(request_id, actor)
    try:
        return brief.brief(data)
    except Exception as exc:  # noqa: BLE001 — read-only endpoint: the rules brief always answers
        log.warning("brief failed: %s", exc)
        return {"markdown": brief.rules_brief(data), "source": "rules", "model": None, "generated_at": iso_ts(clock.now())}


@router.get("/events")
def events(since: int | None = Query(None, ge=0), limit: int = Query(100, ge=1, le=500)) -> dict:
    try:
        with workflow_read() as repo:
            return analytics.events_view(repo, since, limit)
    except Exception as exc:  # noqa: BLE001 — the live feed never 5xx
        log.warning("events failed: %s", exc)
        return {"cursor": since, "events": [], "degraded_reason": f"live feed unavailable ({type(exc).__name__})"}


@router.get("/inbox")
def inbox(actor: Actor = Depends(current_actor)) -> dict:
    def build() -> tuple[dict, ReadResult]:
        with workflow_read() as repo:
            return analytics.inbox_view(repo, actor), repo_result(repo)

    return safe_read(build, lambda: {"approvals": [], "info_requests": [], "mentions": [],
                                     "counts": {"approvals": 0, "info_requests": 0, "mentions": 0, "breached": 0}})


@router.get("/notifications")
def list_notifications(unread_only: str | None = None, limit: int = Query(50, ge=1, le=200),
                       actor: Actor = Depends(current_actor)) -> dict:
    def build() -> tuple[dict, ReadResult]:
        with workflow_read() as repo:
            return notifications.list_view(repo, actor, flag(unread_only), limit), repo_result(repo)

    return safe_read(build, lambda: {"items": [], "unread": 0})


@router.post("/notifications/read")
def read_notifications(body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    data = body_dict(body)
    return notifications.mark_read(actor, data.get("ids"), flag(data.get("all")))
