"""Additive, idempotent Lakebase migrations for the app-owned schema (``EIT_APP_SCHEMA``, default ``eit``).

Tracks register their DDL at import time::

    from backend.core import migrations
    migrations.register("domain_0001_tables", '''CREATE TABLE IF NOT EXISTS {app_schema}.transfer_request (...);''')

* ``{app_schema}`` in the SQL is replaced by the quoted schema name; each migration also runs with
  ``search_path = <app_schema>, public`` so unqualified names land in the app schema.
* SQL runs without parameters (multiple statements are fine, ``%`` needs no escaping).
* ``run_all()`` (at startup, in a background thread) creates the schema, takes an advisory lock, applies
  every not-yet-applied migration in registration order — each in its own transaction — and records it in
  ``<app_schema>.schema_migrations``. The app service principal runs it on first deploy, so it creates and
  **owns** the schema. Local dev must use another schema (``eit_dev``) — see scripts/run_local.sh.
* ``ensure()`` lets a write retry a failed startup run (rate-limited) and raises StoreUnavailable if the
  schema still is not there. ``self_check()`` reports missing indexes / constraints / triggers for /api/health.
"""
from __future__ import annotations

import hashlib
import logging
import threading
import time
from typing import Any

from psycopg import sql

from backend.core.config import get_settings
from backend.core.errors import StoreUnavailable, classify_store_error
from backend.core.jsonutil import iso_ts

log = logging.getLogger("eit.migrations")

_registry: list[tuple[str, str]] = []
_reg_lock = threading.Lock()
_run_lock = threading.Lock()
_state: dict[str, Any] = {"status": "pending", "applied": [], "skipped": [], "error": None, "at": None,
                          "attempts": 0, "schema": None}
_last_attempt = 0.0
_ADVISORY_KEY = 7_420_261_209   # constant advisory-lock key for this app's migrations
RETRY_EVERY_S = 10.0
# The deployed app's schema: only the app service principal (running on Databricks Apps) may create and own it.
DEPLOYED_APP_SCHEMA = "eit"


def local_guard_error() -> str | None:
    """Why this process must not create / migrate its app schema (None = allowed)."""
    s = get_settings()
    if s.app_schema == DEPLOYED_APP_SCHEMA and not s.on_databricks_apps:
        return (f"refusing to create or migrate the deployed app schema '{DEPLOYED_APP_SCHEMA}' from a local run — "
                f"the app service principal must create and own it; use EIT_APP_SCHEMA=eit_dev locally")
    return None


def register(name: str, sql_text: str) -> None:
    """Register a migration (idempotent for the same name + SQL; a different SQL under a used name is a bug)."""
    if not name or not sql_text or not sql_text.strip():
        raise ValueError("a migration needs a name and SQL")
    with _reg_lock:
        for existing, text in _registry:
            if existing == name:
                if text != sql_text:
                    raise ValueError(f"migration {name!r} is already registered with different SQL")
                return
        _registry.append((name, sql_text))


def registered() -> list[str]:
    with _reg_lock:
        return [n for n, _ in _registry]


def _checksum(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def _render(text: str, schema: str) -> str:
    return text.replace("{app_schema}", sql.Identifier(schema).as_string(None))


def run_all() -> dict:
    """Apply pending migrations. Never raises: the outcome is returned and kept for /api/health."""
    global _last_attempt
    from backend.core import lakebase

    with _run_lock:
        _last_attempt = time.time()
        schema = get_settings().app_schema
        applied: list[str] = []
        skipped: list[str] = []
        _state["attempts"] += 1
        guard = local_guard_error()
        if guard:
            log.error(guard)
            _state.update(status="failed", applied=[], skipped=[], error=guard, schema=schema, at=iso_ts(_now()))
            return dict(_state)
        try:
            with _reg_lock:
                items = list(_registry)
            with lakebase.connection() as conn:
                conn.execute(sql.SQL("CREATE SCHEMA IF NOT EXISTS {}").format(sql.Identifier(schema)))
                conn.execute(sql.SQL("CREATE TABLE IF NOT EXISTS {}.schema_migrations (name TEXT PRIMARY KEY, "
                                     "checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())")
                             .format(sql.Identifier(schema)))
                conn.execute("SELECT pg_advisory_lock(%s)", (_ADVISORY_KEY,))
                try:
                    done = {r[0]: r[1] for r in conn.execute(
                        sql.SQL("SELECT name, checksum FROM {}.schema_migrations").format(sql.Identifier(schema))).fetchall()}
                    for name, text in items:
                        if name in done:
                            if done[name] != _checksum(text):
                                log.warning("migration %s changed since it was applied (additive migrations only)", name)
                            skipped.append(name)
                            continue
                        with conn.transaction():
                            conn.execute(sql.SQL("SET LOCAL search_path TO {}, public").format(sql.Identifier(schema)))
                            conn.execute(_render(text, schema))
                            conn.execute(sql.SQL("INSERT INTO {}.schema_migrations (name, checksum) VALUES (%s, %s) "
                                                 "ON CONFLICT (name) DO NOTHING").format(sql.Identifier(schema)),
                                         (name, _checksum(text)))
                        applied.append(name)
                        log.info("migration applied: %s", name)
                finally:
                    conn.execute("SELECT pg_advisory_unlock(%s)", (_ADVISORY_KEY,))
            _state.update(status="ok", applied=applied, skipped=skipped, error=None, schema=schema,
                          at=iso_ts(_now()))
        except Exception as exc:  # noqa: BLE001 — startup must never crash on a store outage
            err = classify_store_error(exc)
            log.warning("migrations failed: %s", err.detail)
            _state.update(status="failed", applied=applied, skipped=skipped, error=err.detail, schema=schema,
                          at=iso_ts(_now()))
        return dict(_state)


def _now():
    import datetime as dt

    return dt.datetime.now(dt.timezone.utc)


def state() -> dict:
    return dict(_state)


def ensure() -> None:
    """Writes call this first: retry a failed/pending run at most every 10 s; raise if still not applied."""
    if _state["status"] == "ok":
        return
    if time.time() - _last_attempt >= RETRY_EVERY_S:
        run_all()
    if _state["status"] != "ok":
        raise StoreUnavailable(f"the app's Lakebase schema is not ready: {_state['error'] or 'migrations pending'}",
                               code="not_provisioned")


def self_check(required: list[str]) -> list[str]:
    """Names (indexes, constraints, triggers) in the app schema that are missing. Raises StoreUnavailable."""
    from backend.core import lakebase

    if not required:
        return []
    schema = get_settings().app_schema
    with lakebase.connection() as conn:
        rows = conn.execute(
            "SELECT indexname FROM pg_indexes WHERE schemaname = %(s)s "
            "UNION SELECT c.conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = %(s)s "
            "UNION SELECT t.tgname FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid "
            "JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = %(s)s AND NOT t.tgisinternal",
            {"s": schema}).fetchall()
    present = {r[0] for r in rows}
    return [name for name in required if name not in present]


# ---------------------------------------------------------------------------------------------- core DDL
# Governance tables: e_signature (kept for signed governed changes), audit_trail (append-only), app_role.

CORE_DDL = """
CREATE TABLE IF NOT EXISTS {app_schema}.e_signature (
    signature_id TEXT PRIMARY KEY,
    signer       TEXT NOT NULL,
    meaning      TEXT NOT NULL,
    signed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    record_type  TEXT NOT NULL,
    record_id    TEXT NOT NULL,
    record_hash  TEXT NOT NULL,
    reason       TEXT NOT NULL,
    CONSTRAINT e_signature_meaning_chk CHECK (meaning IN ('AUTHORED', 'REVIEWED', 'APPROVED', 'REJECTED')),
    CONSTRAINT e_signature_hash_chk CHECK (record_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT e_signature_reason_chk CHECK (length(btrim(reason)) > 0)
);
CREATE INDEX IF NOT EXISTS e_signature_record_idx ON {app_schema}.e_signature (record_type, record_id, signed_at DESC);
CREATE INDEX IF NOT EXISTS e_signature_signer_idx ON {app_schema}.e_signature (signer, signed_at DESC);

CREATE TABLE IF NOT EXISTS {app_schema}.audit_trail (
    audit_id     BIGSERIAL PRIMARY KEY,
    occurred_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor        TEXT NOT NULL,
    action       TEXT NOT NULL,
    entity_type  TEXT NOT NULL,
    entity_id    TEXT NOT NULL,
    before_value JSONB,
    after_value  JSONB,
    reason       TEXT NOT NULL DEFAULT '',
    signature_id TEXT CONSTRAINT audit_trail_signature_fk REFERENCES {app_schema}.e_signature (signature_id)
);
CREATE INDEX IF NOT EXISTS audit_trail_occurred_idx ON {app_schema}.audit_trail (occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_trail_entity_idx ON {app_schema}.audit_trail (entity_type, entity_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_trail_actor_idx ON {app_schema}.audit_trail (actor, occurred_at DESC);

CREATE OR REPLACE FUNCTION {app_schema}.eit_append_only() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
    RAISE EXCEPTION '% is append-only (ALCOA+): % refused', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END
$fn$;
DROP TRIGGER IF EXISTS audit_trail_append_only ON {app_schema}.audit_trail;
CREATE TRIGGER audit_trail_append_only BEFORE UPDATE OR DELETE ON {app_schema}.audit_trail
    FOR EACH ROW EXECUTE FUNCTION {app_schema}.eit_append_only();
DROP TRIGGER IF EXISTS e_signature_append_only ON {app_schema}.e_signature;
CREATE TRIGGER e_signature_append_only BEFORE UPDATE OR DELETE ON {app_schema}.e_signature
    FOR EACH ROW EXECUTE FUNCTION {app_schema}.eit_append_only();

CREATE TABLE IF NOT EXISTS {app_schema}.app_role (
    email         TEXT NOT NULL,
    role          TEXT NOT NULL,
    granted_by    TEXT NOT NULL,
    granted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    reason        TEXT NOT NULL,
    revoked_by    TEXT,
    revoked_at    TIMESTAMPTZ,
    revoke_reason TEXT,
    CONSTRAINT app_role_pk PRIMARY KEY (email, role),
    CONSTRAINT app_role_role_chk CHECK (role IN ('admin', 'coordinator')),
    CONSTRAINT app_role_email_chk CHECK (email = lower(email) AND position('@' IN email) > 1),
    CONSTRAINT app_role_revoke_chk CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX IF NOT EXISTS app_role_active_idx ON {app_schema}.app_role (role, email) WHERE revoked_at IS NULL;
"""

CORE_REQUIRED = ["e_signature_record_idx", "e_signature_meaning_chk", "audit_trail_occurred_idx",
                 "audit_trail_entity_idx", "audit_trail_append_only", "e_signature_append_only",
                 "app_role_pk", "app_role_active_idx", "app_role_role_chk"]

register("core_0001_governance", CORE_DDL)
