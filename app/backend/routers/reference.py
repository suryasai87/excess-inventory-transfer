"""Reference data, the people directory, and the lakehouse (gold, 3-tier) reads."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Query
from fastapi.responses import JSONResponse

from backend.core.identity import Actor, current_actor
from backend.core.jsonutil import clean
from backend.core.reader import ReadResult, combine
from backend.domain import analytics, lakehouse, people
from backend.domain.repo import workflow_read
from backend.domain.views import opportunity_payload
from backend.routers.common import body_dict, flag, repo_result, safe_read

router = APIRouter(prefix="/api", tags=["reference"])


@router.get("/reference")
def reference() -> dict:
    return safe_read(lakehouse.reference_view, lambda: {"company": "", "email_domain": "", "stages": [], "franchises": [],
                                                        "regions": [], "locations": [], "reroute_reasons": [],
                                                        "priorities": []})


@router.get("/people")
def list_people(function: str | None = None, q: str | None = Query(None, max_length=120),
                include_inactive: str | None = None) -> dict:
    def build() -> tuple[list[dict], ReadResult]:
        with workflow_read() as repo:
            rows = list(repo.people_map().values())
            res = repo_result(repo)
        if function:
            rows = [p for p in rows if p.get("function") == function.upper()]
        if not flag(include_inactive):
            rows = [p for p in rows if p.get("active", True)]
        if q:
            ql = q.lower()
            rows = [p for p in rows if ql in p["email"] or ql in (p.get("display_name") or "").lower()
                    or ql in (p.get("title") or "").lower()]
        rows.sort(key=lambda p: ((p.get("function") or ""), (p.get("display_name") or p["email"])))
        return [people.person_out(p) for p in rows], res

    return safe_read(build, list)


@router.post("/people", status_code=201)
def create_person(body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    return people.create_person(actor, body_dict(body))


@router.patch("/people/{email}")
def update_person(email: str, body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    return people.update_person(actor, email, body_dict(body))


# ---------------------------------------------------------------------------------------------- lakehouse (gold)

@router.get("/opportunities")
def opportunities(franchise: str | None = None, source_region: str | None = None, dest_region: str | None = None,
                  q: str | None = Query(None, max_length=120), limit: int | None = Query(None, ge=1, le=1000)) -> dict:
    def build() -> tuple[dict, ReadResult]:
        res = lakehouse.opportunities_all()
        rows = lakehouse.opportunity_rows(res, franchise, source_region, dest_region, q)
        totals = lakehouse.opportunity_totals(rows)
        with workflow_read() as repo:
            live = analytics.live_requests_by_opportunity(repo)
            wres = repo_result(repo)
        target = lakehouse.target_dos_by_sku()
        out = []
        for r in (rows[:limit] if limit else rows):
            o = opportunity_payload(r, live.get(r["opportunity_id"]))
            if r.get("sku") in target:
                o["target_dos_days"] = target[r["sku"]]
            out.append(o)
        return {"rows": out, "totals": totals}, combine(res, wres)

    return safe_read(build, lambda: {"rows": [], "totals": {"count": 0, "value_usd": 0, "net_benefit_usd": 0,
                                                            "write_off_avoided_usd": 0}})


@router.get("/excess")
def excess(franchise: str | None = None, region: str | None = None, risk: str | None = None,
           q: str | None = Query(None, max_length=120), limit: int | None = Query(None, ge=1, le=2000)) -> dict:
    return safe_read(lambda: lakehouse.excess_view(franchise, region, risk, limit, q),
                     lambda: {"rows": [], "totals": {"positions": 0, "excess_value_usd": 0, "expiry_risk_value_usd": 0}})


@router.get("/lanes")
def lanes() -> dict:
    return safe_read(lakehouse.lanes_view, list)


@router.get("/baseline")
def baseline() -> dict:
    return safe_read(lakehouse.baseline_view, lambda: {"monthly": [], "causes": [], "summary": {
        "requests": 0, "avg_cycle_days": 0, "p90_cycle_days": 0, "misroute_rate": 0, "misroute_delay_days": 0,
        "expired_value_usd": 0}})


def created(payload: Any) -> JSONResponse:
    return JSONResponse(clean(payload), status_code=201)
