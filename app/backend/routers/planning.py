"""Waves (sprints) and routing administration."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends
from fastapi.responses import JSONResponse

from backend.core.identity import Actor, current_actor
from backend.core.jsonutil import clean
from backend.core.reader import ReadResult
from backend.domain import lakehouse, rules_admin, waves
from backend.domain.repo import workflow_read
from backend.routers.common import body_dict, repo_result, safe_read

router = APIRouter(prefix="/api", tags=["planning"])


# ---------------------------------------------------------------------------------------------- waves

@router.get("/waves")
def list_waves() -> dict:
    def build() -> tuple[list, ReadResult]:
        with workflow_read() as repo:
            return waves.list_view(repo), repo_result(repo)

    return safe_read(build, list)


@router.get("/waves/{wave_id}")
def get_wave(wave_id: str) -> dict:
    def build() -> tuple[dict, ReadResult]:
        with workflow_read() as repo:
            return waves.detail_view(repo, wave_id), repo_result(repo)

    return safe_read(build, dict)


@router.post("/waves", status_code=201)
def create_wave(body: Any = Body(None), actor: Actor = Depends(current_actor)) -> JSONResponse:
    return JSONResponse(clean(waves.create_wave(actor, body_dict(body))), status_code=201)


@router.patch("/waves/{wave_id}")
def update_wave(wave_id: str, body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    return waves.update_wave(actor, wave_id, body_dict(body))


# ---------------------------------------------------------------------------------------------- routing admin

@router.get("/routing/rules")
def list_rules(stage: str | None = None) -> dict:
    def build() -> tuple[dict, ReadResult]:
        with workflow_read() as repo:
            return rules_admin.rules_view(repo, stage), repo_result(repo)

    return safe_read(build, lambda: {"rules": [], "coverage": {"FINANCE": [], "TRADE": [], "IBP": []}})


@router.post("/routing/rules", status_code=201)
def create_rule(body: Any = Body(None), actor: Actor = Depends(current_actor)) -> JSONResponse:
    return JSONResponse(clean(rules_admin.create_rule(actor, body_dict(body))), status_code=201)


@router.put("/routing/rules/{rule_id}")
def update_rule(rule_id: str, body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    return rules_admin.update_rule(actor, rule_id, body_dict(body))


@router.get("/routing/rules/{rule_id}/history")
def rule_history(rule_id: str) -> dict:
    def build() -> tuple[list, ReadResult]:
        with workflow_read() as repo:
            return rules_admin.history_view(repo, rule_id), repo_result(repo)

    return safe_read(build, list)


@router.get("/routing/insights")
def routing_insights() -> dict:
    def build() -> tuple[dict, ReadResult]:
        base, bres = lakehouse.baseline_view()
        with workflow_read() as repo:
            return rules_admin.insights_view(repo, base["causes"]), repo_result(repo, bres)

    return safe_read(build, lambda: {"insights": [], "reroutes": [], "legacy_causes": []})


@router.post("/routing/insights/apply")
def apply_insight(body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    data = body_dict(body)
    return rules_admin.apply_insight(actor, data.get("insight_id"), data.get("reason"))
