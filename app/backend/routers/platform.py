"""Platform: health, identity (``/me`` incl. act-as), Where-it-runs resources, the ER data-model payload."""
from __future__ import annotations

import logging
import threading
import time
from typing import Any

from fastapi import APIRouter, Depends

from backend.core import lakebase, migrations, roles
from backend.core.config import get_settings
from backend.core.identity import Actor, current_actor
from backend.core.reader import ReadResult
from backend.domain import perms, seed
from backend.domain.people import person_out
from backend.domain.repo import PgRepo, workflow_read
from backend.domain.schema import REQUIRED_OBJECTS
from backend.governance import data_model, resources
from backend.routers.common import repo_result, safe_read

log = logging.getLogger("eit.platform")
router = APIRouter(prefix="/api", tags=["platform"])

COUNT_NAMES = {"person": "people", "routing_rule": "rules", "transfer_wave": "waves", "transfer_request": "requests",
               "approval_step": "steps", "comment": "comments", "reroute_event": "reroutes",
               "sap_movement_order": "sap_orders", "activity_event": "events", "notification": "notifications",
               "routing_rule_version": "rule_versions"}

# warehouse reachability: checked in the background (a cold serverless warehouse can take > 10 s to answer)
_wh_lock = threading.Lock()
_wh: dict[str, Any] = {"at": 0.0, "ok": False, "error": "not checked yet", "running": False}
WAREHOUSE_TTL_S = 300.0


def _check_warehouse() -> None:
    from backend.core import warehouse

    try:
        warehouse.ping()
        ok, err = True, None
    except Exception as exc:  # noqa: BLE001
        ok, err = False, f"{type(exc).__name__}: {str(exc)[:160]}"
    with _wh_lock:
        _wh.update(at=time.time(), ok=ok, error=err, running=False)


def warehouse_status() -> dict[str, Any]:
    s = get_settings()
    if not s.warehouse_id:
        return {"ok": False, "error": "EIT_WAREHOUSE_ID not configured"}
    with _wh_lock:
        stale = time.time() - _wh["at"] > WAREHOUSE_TTL_S
        if stale and not _wh["running"]:
            _wh["running"] = True
            threading.Thread(target=_check_warehouse, name="eit-wh-check", daemon=True).start()
        return {"ok": bool(_wh["ok"]), "error": _wh["error"]}


def health_payload() -> dict[str, Any]:
    s = get_settings()
    lb: dict[str, Any] = {"ok": False, "latency_ms": None, "error": None}
    try:
        lb.update(ok=True, latency_ms=round(lakebase.ping(), 1))
    except Exception as exc:  # noqa: BLE001
        lb["error"] = getattr(exc, "detail", None) or f"{type(exc).__name__}: {str(exc)[:160]}"
    mig = migrations.state()
    status = str(mig.get("status"))
    error = mig.get("error")
    applied = sorted(set(mig.get("applied") or []) | set(mig.get("skipped") or []))
    if status == "ok":
        applied = migrations.registered()
    seed_state = seed.state()
    counts = dict(seed_state.get("counts") or {})
    if lb["ok"] and status == "ok":
        try:
            missing = migrations.self_check(migrations.CORE_REQUIRED + REQUIRED_OBJECTS)
            if missing:
                status, error = "incomplete", f"missing database objects: {', '.join(missing)}"
            with lakebase.connection() as conn:
                raw = PgRepo(conn).counts()
            counts = {COUNT_NAMES.get(k, k): v for k, v in raw.items()}
        except Exception as exc:  # noqa: BLE001
            log.info("health detail check failed: %s", exc)
    ok = bool(lb["ok"]) and status == "ok"
    return {"status": "ok" if ok else "degraded", "version": s.version, "app_name": s.app_name, "lakebase": lb,
            "warehouse": warehouse_status(), "migrations": {"status": status, "applied": applied, "error": error},
            "seed": {"status": seed_state.get("status"), "counts": counts}, "kiosk": s.kiosk,
            "demo_personas": s.demo_personas, "ai_enabled": s.ai_enabled}


@router.get("/health")
def health() -> dict:
    try:
        return health_payload()
    except Exception as exc:  # noqa: BLE001 — health always answers 200
        s = get_settings()
        return {"status": "degraded", "version": s.version, "app_name": s.app_name,
                "lakebase": {"ok": False, "latency_ms": None, "error": type(exc).__name__},
                "warehouse": {"ok": False, "error": None}, "migrations": {"status": "unknown", "applied": [], "error": None},
                "seed": {"status": "unknown", "counts": {}}, "kiosk": s.kiosk, "demo_personas": s.demo_personas,
                "ai_enabled": s.ai_enabled}


@router.get("/me")
def me(actor: Actor = Depends(current_actor)) -> dict:
    s = get_settings()
    have = sorted(roles.roles_of(actor.real_email)) if not actor.anonymous else []
    person = person_out(actor.person) if actor.person else None
    return {"email": actor.email, "real_email": actor.real_email,
            "display_name": actor.display_name or (person or {}).get("display_name"),
            "acting_as": person if actor.is_persona else None, "person": person, "roles": have,
            "is_admin": "admin" in have, "is_coordinator": "coordinator" in have,
            "can_coordinate": perms.coordinates(actor), "demo_personas": s.demo_personas, "kiosk": s.kiosk}


@router.get("/platform/resources")
def platform_resources() -> dict:
    try:
        return resources.groups()
    except Exception as exc:  # noqa: BLE001 — Where-it-runs never fails the page
        log.warning("resources failed: %s", exc)
        return {"groups": []}


def _data_model_view() -> tuple[dict, ReadResult]:
    with workflow_read() as repo:
        res = repo_result(repo)
    if res.source != "lakebase":
        res.degraded_reason = ("app schema unreachable — the data model is documented from the shipped contracts"
                               + (f" ({res.degraded_reason})" if res.degraded_reason else ""))
    return data_model.payload(), res


@router.get("/data-model")
def get_data_model() -> dict:
    return safe_read(_data_model_view, lambda: {"schemas": [], "tables": [], "domains": [], "relationships": [],
                                                "primary_keys": {}, "architecture": {"nodes": [], "edges": []}})
