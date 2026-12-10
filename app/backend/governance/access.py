"""In-app access delegation — admins grant / revoke ``admin`` and ``coordinator`` to any email, no redeploy.

Rules (house standard): the deployer (first ``EIT_PLATFORM_ADMINS`` entry) and the bootstrap admins are admins from
the environment and cannot be revoked in the app; the last admin cannot be removed; a reason is required on every
change; every change is audited in the same transaction; any email domain is allowed; while the store is down the
bootstrap admins still work, the list degrades to them and every change answers 503. All checks use the REAL
signed-in user (an admin acting as a demo persona keeps admin rights here). The workspace-user picker searches SCIM
as the app service principal and degrades to "type the full email" — never a 500.
"""
from __future__ import annotations

import concurrent.futures
import itertools
import logging
import threading
import time
from typing import Any

from psycopg import sql

from backend.core import audit, roles, writes
from backend.core.config import get_settings, workspace_client
from backend.core.errors import Conflict, NotFound, ValidationFailed
from backend.core.identity import Actor, is_email, normalise_email
from backend.core.jsonutil import clean

log = logging.getLogger("eit.access")

SEARCH_MIN_CHARS = 2
SEARCH_LIMIT = 20
SEARCH_TTL_S = 60.0
SEARCH_TIMEOUT_S = 10.0
_search_cache: dict[str, tuple[float, dict]] = {}
_search_lock = threading.Lock()
_pool = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="eit-scim")


def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def _granted_rows() -> list[dict]:
    from backend.core import lakebase

    with lakebase.connection(timeout=5.0) as conn:
        return [clean(r) for r in lakebase.fetch_all(
            conn, sql.SQL("SELECT email, role, granted_by, granted_at, reason FROM {} WHERE revoked_at IS NULL "
                          "ORDER BY role, granted_at").format(_t("app_role")))]


def list_access() -> dict[str, Any]:
    """``AccessList``: admins (deployer, bootstrap, granted) and coordinators."""
    boot, dep = roles.bootstrap_admins(), roles.deployer()
    admins: list[dict] = [{"email": e, "source": "deployer" if e == dep else "bootstrap", "granted_by": None,
                           "granted_at": None, "reason": "deployment configuration", "removable": False} for e in boot]
    store: dict[str, Any] = {"ok": True, "error": None}
    try:
        rows = _granted_rows()
    except Exception as exc:  # noqa: BLE001 — governance reads degrade: bootstrap admins only
        rows = []
        store = {"ok": False, "error": f"role store unavailable ({type(exc).__name__}: "
                                       f"{str(getattr(exc, 'detail', exc))[:160]}) — showing deployment admins only"}
    coordinators: list[dict] = []
    granted_admins = [r for r in rows if r["role"] == "admin" and r["email"] not in boot]
    for r in rows:
        entry = {"email": r["email"], "source": "granted", "granted_by": r.get("granted_by"),
                 "granted_at": r.get("granted_at"), "reason": r.get("reason"), "removable": True}
        if r["role"] == "admin":
            if r["email"] in boot:
                continue
            entry["removable"] = bool(boot) or len(granted_admins) > 1
            admins.append(entry)
        elif r["role"] == "coordinator":
            coordinators.append(entry)
    return {"admins": admins, "coordinators": coordinators, "store": store}


def _validate(email: str | None, role: str | None, reason: str | None) -> tuple[str, str, str]:
    e = normalise_email(email)
    if not is_email(e):
        raise ValidationFailed("enter a valid email address", code="invalid_email")
    r = (role or "").strip().lower()
    if r not in roles.ROLES:
        raise ValidationFailed(f"role must be one of {', '.join(roles.ROLES)}", code="invalid_role")
    why = (reason or "").strip()
    if len(why) < 3:
        raise ValidationFailed("a reason (at least 3 characters) is required", code="reason_required")
    return e, r, why[:500]


def grant(actor: Actor, email: str | None, role: str | None, reason: str | None) -> dict[str, Any]:
    email_n, role_n, reason_n = _validate(email, role, reason)                 # 400
    with writes.transaction() as conn:                                          # 503 (kiosk / store)
        roles.require(actor, "admin")                                           # 403 (real user)
        if role_n == "admin" and email_n in roles.bootstrap_admins():
            raise Conflict(f"{email_n} is already an admin from the deployment configuration", code="already_granted")
        before = conn.execute(sql.SQL("SELECT email, role, granted_by, granted_at, reason, revoked_by, revoked_at "
                                      "FROM {} WHERE email = %s AND role = %s FOR UPDATE").format(_t("app_role")),
                              (email_n, role_n)).fetchone()
        if before is not None and before[6] is None:
            raise Conflict(f"{email_n} already has the {role_n} role", code="already_granted")     # 409
        row = conn.execute(
            sql.SQL("INSERT INTO {} (email, role, granted_by, granted_at, reason) VALUES (%s, %s, %s, now(), %s) "
                    "ON CONFLICT (email, role) DO UPDATE SET granted_by = EXCLUDED.granted_by, granted_at = now(), "
                    "reason = EXCLUDED.reason, revoked_by = NULL, revoked_at = NULL, revoke_reason = NULL "
                    "RETURNING granted_at").format(_t("app_role")),
            (email_n, role_n, actor.real_email, reason_n)).fetchone()
        audit.record(conn, actor.email, "role.grant", "app_role", f"{email_n}:{role_n}",
                     before=None if before is None else {"granted_by": before[2], "granted_at": before[3],
                                                         "revoked_by": before[5], "revoked_at": before[6]},
                     after={"email": email_n, "role": role_n, "granted_by": actor.real_email}, reason=reason_n,
                     real_user=actor.real_email)
    roles.invalidate()
    out: dict[str, Any] = {"email": email_n, "role": role_n, "granted_by": actor.real_email,
                           "granted_at": clean(row[0]), "reason": reason_n}
    known = is_workspace_user(email_n)
    if known is False:
        out["warning"] = (f"{email_n} is not a workspace user yet — the role takes effect as soon as they are added "
                          "to the workspace and open the app")
    return out


def revoke(actor: Actor, email: str | None, role: str | None, reason: str | None) -> dict[str, Any]:
    email_n, role_n, reason_n = _validate(email, role, reason)                 # 400
    with writes.transaction() as conn:                                          # 503
        roles.require(actor, "admin")                                           # 403
        if role_n == "admin" and email_n in roles.bootstrap_admins():
            source = "deployer" if email_n == roles.deployer() else "bootstrap"
            raise Conflict(f"{email_n} is a {source} admin from the deployment configuration and can't be revoked "
                           "in the app", code="not_revocable")
        if role_n == "admin":
            granted = {r[0] for r in conn.execute(
                sql.SQL("SELECT email FROM {} WHERE role = 'admin' AND revoked_at IS NULL FOR UPDATE").format(_t("app_role"))
            ).fetchall()}
            remaining = (set(roles.bootstrap_admins()) | granted) - {email_n}
            if not remaining:
                raise Conflict("the last admin can't be removed — grant admin to someone else first", code="last_admin")
        n = conn.execute(sql.SQL("UPDATE {} SET revoked_by = %s, revoked_at = now(), revoke_reason = %s "
                                 "WHERE email = %s AND role = %s AND revoked_at IS NULL").format(_t("app_role")),
                         (actor.real_email, reason_n, email_n, role_n)).rowcount
        if not n:
            raise NotFound(f"{email_n} has no active {role_n} grant", code="not_granted")
        audit.record(conn, actor.email, "role.revoke", "app_role", f"{email_n}:{role_n}",
                     before={"email": email_n, "role": role_n, "active": True},
                     after={"email": email_n, "role": role_n, "active": False}, reason=reason_n,
                     real_user=actor.real_email)
    roles.invalidate()
    return {"email": email_n, "role": role_n, "revoked_by": actor.real_email, "reason": reason_n}


# ---------------------------------------------------------------------------------------------- directory (SCIM)

def _scim(filter_expr: str, limit: int) -> list[dict]:
    w = workspace_client()
    it = w.users.list(filter=filter_expr, attributes="userName,displayName", count=limit)
    out = []
    for u in itertools.islice(it, limit):          # the iterator pages forever otherwise
        name = normalise_email(getattr(u, "user_name", None))
        if name:
            out.append({"email": name, "display_name": getattr(u, "display_name", None)})
    return out


def _sanitize(q: str | None) -> str:
    return "".join(ch for ch in (q or "") if ch not in '"\\\n\r\t').strip()[:64]


def search_users(q: str | None) -> dict[str, Any]:
    """Type-ahead over the workspace directory (SCIM, as the app SP) — cached 60 s, never raises."""
    term = _sanitize(q)
    if len(term) < SEARCH_MIN_CHARS:
        return {"users": [], "source": "none", "reason": f"type at least {SEARCH_MIN_CHARS} characters"}
    key = term.lower()
    with _search_lock:
        hit = _search_cache.get(key)
        if hit and time.time() - hit[0] < SEARCH_TTL_S:
            return hit[1]
    expr = f'userName co "{term}" or displayName co "{term}"'
    try:
        users = _pool.submit(_scim, expr, SEARCH_LIMIT).result(timeout=SEARCH_TIMEOUT_S)
        out: dict[str, Any] = {"users": users, "source": "scim", "reason": None}
    except Exception as exc:  # noqa: BLE001 — directory lookups degrade; typing any email still works
        out = {"users": [], "source": "none",
               "reason": f"workspace directory unavailable ({type(exc).__name__}) — type the full email instead"}
    if is_email(normalise_email(term)) and not any(u["email"] == normalise_email(term) for u in out["users"]):
        out["users"].append({"email": normalise_email(term), "display_name": None})
    with _search_lock:
        _search_cache[key] = (time.time(), out)
        if len(_search_cache) > 500:
            _search_cache.clear()
    return out


def is_workspace_user(email: str) -> bool | None:
    """True / False from SCIM, None when the directory can't be read."""
    try:
        users = _pool.submit(_scim, f'userName eq "{_sanitize(email)}"', 1).result(timeout=SEARCH_TIMEOUT_S)
    except Exception:  # noqa: BLE001
        return None
    return any(u["email"] == email for u in users)
