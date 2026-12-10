"""Admin: access delegation (admins / coordinators), the workspace-user picker, demo reset, audit trail.

Every check here uses the REAL signed-in user (an admin acting as a demo persona keeps these endpoints); non-admins
get 403, never a 500."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends, Query

from backend.core import audit, lakebase, roles
from backend.core.errors import Forbidden
from backend.core.identity import Actor, current_actor
from backend.core.jsonutil import clean, iso_ts
from backend.domain import clock, seed
from backend.governance import access
from backend.routers.common import body_dict

router = APIRouter(prefix="/api", tags=["admin"])


@router.get("/access/admins")
def list_access(actor: Actor = Depends(current_actor)) -> dict:
    roles.require(actor, "admin")
    return access.list_access()


@router.post("/access/roles", status_code=201)
def grant_role(body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    b = body_dict(body)
    return access.grant(actor, b.get("email"), b.get("role"), b.get("reason"))


@router.post("/access/roles/revoke")
def revoke_role(body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    b = body_dict(body)
    return access.revoke(actor, b.get("email"), b.get("role"), b.get("reason"))


@router.get("/access/workspace-users")
def workspace_users(q: str = Query("", max_length=128), actor: Actor = Depends(current_actor)) -> dict:
    roles.require(actor, "admin")
    return access.search_users(q)


@router.post("/admin/reset-demo")
def reset_demo(body: Any = Body(None), actor: Actor = Depends(current_actor)) -> dict:
    return seed.reset_demo(actor, body_dict(body).get("reason"))


@router.get("/audit")
def audit_trail(limit: int = Query(100, ge=1, le=1000), entity_type: str | None = None, entity_id: str | None = None,
                actor: Actor = Depends(current_actor)) -> dict:
    if not roles.roles_of(actor.real_email) & {"admin", "coordinator"}:
        raise Forbidden("the audit trail requires the admin or coordinator role")
    try:
        with lakebase.connection() as conn:
            rows = audit.recent(conn, limit, entity_type, entity_id)
        return {"source": "lakebase", "as_of": iso_ts(clock.now()), "degraded_reason": None, "data": clean(rows)}
    except Exception as exc:  # noqa: BLE001 — governance reads degrade instead of failing
        return {"source": "synthetic", "as_of": None, "data": [],
                "degraded_reason": f"audit trail unavailable ({type(exc).__name__}: "
                                   f"{str(getattr(exc, 'detail', exc))[:160]}) — nothing is shown rather than guessed"}
