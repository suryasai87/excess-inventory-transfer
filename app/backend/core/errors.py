"""Typed application errors — raise these from any track; ``app.py`` maps them to ``{detail, code}``.

Write endpoints check in this order so a client always sees the most fundamental problem first:
400 ``ValidationFailed`` → 503 ``StoreUnavailable`` (store down, kiosk mode, missing table) → 403 ``Forbidden``
→ 409 ``Conflict`` → 2xx. Reads never raise these for data problems (they degrade instead), except
``Forbidden`` on admin-only views.
"""
from __future__ import annotations

from typing import Any


class AppError(Exception):
    status: int = 500
    code: str = "error"

    def __init__(self, detail: str, code: str | None = None, *, extra: dict[str, Any] | None = None) -> None:
        super().__init__(detail)
        self.detail = detail
        if code:
            self.code = code
        self.extra: dict[str, Any] = dict(extra or {})

    def body(self) -> dict[str, Any]:
        return {"detail": self.detail, "code": self.code, **self.extra}


class ValidationFailed(AppError):
    status = 400
    code = "validation"


class StoreUnavailable(AppError):
    status = 503
    code = "store_unavailable"


class Forbidden(AppError):
    status = 403
    code = "forbidden"


class Conflict(AppError):
    status = 409
    code = "conflict"


class NotFound(AppError):
    status = 404
    code = "not_found"


# SQLSTATEs that mean "the store is reachable but not provisioned for us" — the setup job / first deploy fixes them.
NOT_PROVISIONED_SQLSTATES = {"42P01", "42501", "3F000", "3D000", "42703", "42883"}
RETRYABLE_SQLSTATES = {"40001", "40P01", "55P03"}


def sqlstate_of(exc: BaseException) -> str | None:
    state = getattr(exc, "sqlstate", None)
    if state:
        return str(state)
    diag = getattr(exc, "diag", None)
    return getattr(diag, "sqlstate", None) if diag is not None else None


def classify_store_error(exc: BaseException, what: str = "Lakebase") -> AppError:
    """Map a psycopg / pool exception raised during a governed write to the right typed error."""
    if isinstance(exc, AppError):
        return exc
    state = sqlstate_of(exc)
    msg = f"{type(exc).__name__}: {str(exc).strip()[:240]}"
    if state in NOT_PROVISIONED_SQLSTATES:
        return StoreUnavailable(f"{what} is not provisioned for the app ({state}) — run the setup job / redeploy. {msg}",
                                code="not_provisioned")
    if state == "23505":
        return Conflict(f"duplicate record: {msg}", code="duplicate")
    if state in RETRYABLE_SQLSTATES:
        return Conflict(f"concurrent update, please retry: {msg}", code="retry")
    if state == "57014":
        return StoreUnavailable(f"{what} statement timed out: {msg}", code="timeout")
    if state and state.startswith("23"):
        return ValidationFailed(f"record rejected by a constraint: {msg}", code="constraint")
    return StoreUnavailable(f"{what} unavailable: {msg}")
