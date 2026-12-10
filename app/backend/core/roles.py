"""In-app roles: ``admin`` and ``coordinator`` (Demand CoE: may execute SAP steps, plan waves, reroute and override).

Effective roles = bootstrap admins from the environment (``EIT_PLATFORM_ADMINS`` — the bundle sets
``<deployer>,<var.platform_admins>``, so the deployer is always an admin) ∪ active grants in
``<app_schema>.app_role``. The grant map is cached for 10 s and invalidated on every grant/revoke, so a
grant works on the grantee's next click. When the store is down, bootstrap admins still work.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Literal

from psycopg import sql

from backend.core.config import get_settings
from backend.core.errors import Forbidden

log = logging.getLogger("eit.roles")

ROLES: tuple[str, ...] = ("admin", "coordinator")
ROLES_TTL_S = 10.0
AdminSource = Literal["deployer", "bootstrap", "granted"]

_lock = threading.Lock()
_cache: dict = {"at": 0.0, "grants": {}, "ok": False, "error": None}


def bootstrap_admins() -> tuple[str, ...]:
    return get_settings().platform_admins


def deployer() -> str | None:
    return get_settings().deployer


def _load_grants() -> dict[str, set[str]]:
    from backend.core import lakebase

    with lakebase.connection(timeout=5.0) as conn:
        rows = conn.execute(sql.SQL("SELECT email, role FROM {}.app_role WHERE revoked_at IS NULL")
                            .format(sql.Identifier(get_settings().app_schema))).fetchall()
    out: dict[str, set[str]] = {}
    for email, role in rows:
        out.setdefault(str(email).lower(), set()).add(str(role))
    return out


def grants() -> dict[str, set[str]]:
    """Active grants ``{email: {roles}}`` (TTL-cached; {} while the store is unreachable)."""
    with _lock:
        if time.time() - _cache["at"] < ROLES_TTL_S:
            return {k: set(v) for k, v in _cache["grants"].items()}
    try:
        loaded, ok, err = _load_grants(), True, None
    except Exception as exc:  # noqa: BLE001 — store down: bootstrap admins still work
        loaded, ok, err = {}, False, f"{type(exc).__name__}: {str(getattr(exc, 'detail', exc))[:200]}"
        log.info("role store unavailable: %s", err)
    with _lock:
        _cache.update(at=time.time(), grants=loaded, ok=ok, error=err)
    return {k: set(v) for k, v in loaded.items()}


def store_status() -> dict:
    grants()
    with _lock:
        return {"ok": bool(_cache["ok"]), "error": _cache["error"]}


def invalidate() -> None:
    with _lock:
        _cache.update(at=0.0)


def roles_of(email: str) -> set[str]:
    e = (email or "").strip().lower()
    out = set(grants().get(e, set()))
    if e and e in bootstrap_admins():
        out.add("admin")
    return out


def is_admin(email: str) -> bool:
    return "admin" in roles_of(email)


def effective_admins() -> set[str]:
    return set(bootstrap_admins()) | {e for e, r in grants().items() if "admin" in r}


def admin_source(email: str) -> AdminSource | None:
    e = (email or "").strip().lower()
    if e and e == deployer():
        return "deployer"
    if e in bootstrap_admins():
        return "bootstrap"
    if "admin" in grants().get(e, set()):
        return "granted"
    return None


def require(actor, *roles: str) -> None:
    """Raise Forbidden unless the actor holds at least one of ``roles`` (default: admin)."""
    wanted = roles or ("admin",)
    # role checks always use the REAL signed-in user (an admin acting as a demo persona keeps admin endpoints)
    email = getattr(actor, "real_email", None) or getattr(actor, "email", actor)
    have = roles_of(str(email))
    if not have.intersection(wanted):
        raise Forbidden(f"this action requires the {' or '.join(wanted)} role", code="forbidden",
                        extra={"required_roles": list(wanted)})
