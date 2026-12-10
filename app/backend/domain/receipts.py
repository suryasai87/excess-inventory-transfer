"""Idempotency receipts (``<app_schema>.action_receipt``): an ``Idempotency-Key`` header on a POST action / comment
/ create makes retries safe — the first call records its response in the same transaction as the change, a replay
(same key) returns that recorded response and writes nothing.

Callers lock the request row (``FOR UPDATE``) before ``replay()``, so a concurrent duplicate waits for the first
transaction and then sees its receipt. A key reused for a different request or action is a 409.
"""
from __future__ import annotations

from typing import Any

from psycopg import sql
from psycopg.types.json import Jsonb

from backend.core.config import get_settings
from backend.core.errors import Conflict, ValidationFailed
from backend.core.jsonutil import clean

MAX_KEY = 200


def _t() -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier("action_receipt"))


def validate_key(key: str | None) -> str | None:
    if key is None:
        return None
    k = key.strip()
    if not k:
        return None
    if len(k) > MAX_KEY:
        raise ValidationFailed(f"Idempotency-Key is longer than {MAX_KEY} characters", code="invalid_idempotency_key")
    return k


def replay(conn, key: str | None, request_id: str | None, action: str, actor: str) -> Any | None:
    """The recorded response for ``key`` (None when the key is new)."""
    if not key:
        return None
    row = conn.execute(sql.SQL("SELECT request_id, action, response FROM {} WHERE idempotency_key = %s").format(_t()),
                       (key,)).fetchone()
    if row is None:
        return None
    if (row[0] or None) != (request_id or None) or row[1] != action:
        raise Conflict("this Idempotency-Key was already used for a different request or action", code="duplicate",
                       extra={"idempotency_key": key})
    return row[2]


def record(conn, key: str | None, request_id: str | None, action: str, actor: str, response: Any) -> None:
    if not key:
        return
    conn.execute(sql.SQL("INSERT INTO {} (idempotency_key, request_id, action, actor, response) VALUES (%s, %s, %s, %s, %s)")
                 .format(_t()), (key, request_id, action, actor, Jsonb(clean(response))))
