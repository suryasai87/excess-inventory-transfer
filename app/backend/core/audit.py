"""Audit trail: one append-only row per governed app action (who, as whom, what, before/after, why).

``record()`` writes on the caller's connection, so the audit row commits (or rolls back) in the same
transaction as the change it describes. The table is append-only (an UPDATE/DELETE trigger refuses changes —
see ``core.migrations``).
"""
from __future__ import annotations

from typing import Any

from psycopg import sql
from psycopg.types.json import Jsonb

from backend.core.config import get_settings
from backend.core.errors import ValidationFailed
from backend.core.jsonutil import clean


def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def record(conn, actor: str, action: str, entity_type: str, entity_id: str,
           before: Any = None, after: Any = None, reason: str = "", signature_id: str | None = None,
           real_user: str | None = None) -> int:
    """Insert one audit row and return its ``audit_id``. ``actor`` is the acting identity (a demo persona when the
    signed-in user acts as one); ``real_user`` is the signed-in user (column added by the domain migrations)."""
    if not actor or not action or not entity_type or entity_id is None:
        raise ValidationFailed("audit rows need actor, action, entity_type and entity_id")
    with conn.cursor() as cur:
        cur.execute(
            sql.SQL("INSERT INTO {} (occurred_at, actor, action, entity_type, entity_id, before_value, after_value, "
                    "reason, signature_id, real_user) VALUES (now(), %s, %s, %s, %s, %s, %s, %s, %s, %s) "
                    "RETURNING audit_id").format(_t("audit_trail")),
            (actor.lower(), action, entity_type, str(entity_id),
             None if before is None else Jsonb(clean(before)), None if after is None else Jsonb(clean(after)),
             reason or "", signature_id, (real_user or actor).lower()))
        return int(cur.fetchone()[0])


def recent(conn, limit: int = 100, entity_type: str | None = None, entity_id: str | None = None) -> list[dict]:
    """Newest first. ``limit`` is clamped to 1…1000."""
    limit = max(1, min(int(limit or 100), 1000))
    clauses, params = [], []
    if entity_type:
        clauses.append(sql.SQL("entity_type = %s"))
        params.append(entity_type)
    if entity_id:
        clauses.append(sql.SQL("entity_id = %s"))
        params.append(entity_id)
    where = sql.SQL(" WHERE ") + sql.SQL(" AND ").join(clauses) if clauses else sql.SQL("")
    stmt = sql.SQL("SELECT audit_id, occurred_at, actor, real_user, action, entity_type, entity_id, before_value, "
                   "after_value, reason FROM {}{} ORDER BY occurred_at DESC, audit_id DESC LIMIT {}").format(
        _t("audit_trail"), where, sql.Literal(limit))
    with conn.cursor() as cur:
        cur.execute(stmt, params or None)
        cols = [d.name for d in cur.description]
        return [clean(dict(zip(cols, r))) for r in cur.fetchall()]
