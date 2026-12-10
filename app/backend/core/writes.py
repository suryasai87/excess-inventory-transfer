"""Governed-write helpers shared by every track.

Usage (after validating the request body → 400)::

    writes.require_writable()                 # 503 in kiosk mode
    with writes.transaction() as conn:        # 503 if Lakebase / the app schema is unavailable
        roles.require(actor, "admin")         # 403
        ...                                   # 409 via errors.Conflict
        audit.record(conn, ...)

Any database error raised inside the block is mapped by ``errors.classify_store_error`` (never a bare 500).
"""
from __future__ import annotations

from contextlib import contextmanager
from typing import Iterator

import psycopg

from backend.core import lakebase, migrations
from backend.core.config import get_settings
from backend.core.errors import AppError, StoreUnavailable, classify_store_error


def require_writable() -> None:
    if get_settings().kiosk:
        raise StoreUnavailable("this deployment is read-only (kiosk mode: EIT_ALLOW_MUTATIONS=false)", code="kiosk")


@contextmanager
def transaction(branch_id: str | None = None) -> Iterator[psycopg.Connection]:
    """One Lakebase transaction on the live branch (or ``branch_id``) for a governed write."""
    require_writable()
    migrations.ensure()
    with lakebase.connection(branch_id or get_settings().lakebase_branch) as conn:
        try:
            with conn.transaction():
                yield conn
        except AppError:
            raise
        except psycopg.Error as exc:
            raise classify_store_error(exc) from exc
