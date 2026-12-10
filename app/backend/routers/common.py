"""Router helpers: the never-5xx read wrapper, repo → ReadResult, and request-body parsing."""
from __future__ import annotations

import logging
from typing import Any, Callable

from backend.core.errors import AppError, ValidationFailed
from backend.core.reader import ReadResult, envelope, tier_override
from backend.domain import repo as repo_mod

log = logging.getLogger("eit.api")


def repo_result(repo, *extra: ReadResult | None) -> ReadResult:
    """The envelope source of a workflow view (``lakebase`` / ``synthetic``), optionally combined with gold reads."""
    from backend.core.reader import combine

    base = ReadResult([], repo.source, repo.as_of, repo.degraded_reason, None, "lakebase")  # type: ignore[arg-type]
    return combine(base, *extra) if extra else base


def safe_read(build: Callable[[], tuple[Any, ReadResult]], empty: Callable[[], Any]) -> dict:
    """Run a read view and wrap it in the envelope.

    If the live view fails (an unexpected row shape, a store error mid-way), it is recomputed from the synthetic
    workflow view + the snapshot tier; if that fails too, a contract-shaped empty payload is returned. Client errors
    (4xx ``AppError``, e.g. 404 / 403) propagate. A read endpoint never answers 5xx."""
    try:
        data, res = build()
        return envelope(res, data)
    except AppError as exc:
        if exc.status < 500:
            raise
        reason = exc.detail
    except Exception as exc:  # noqa: BLE001
        log.exception("read view failed on live data")
        reason = f"{type(exc).__name__}: {str(exc)[:200]}"
    note = f"the live view failed ({reason}) — showing the read-only synthetic view"
    try:
        with tier_override("synthetic"), repo_mod.force_synthetic(note):
            data, res = build()
        return envelope(ReadResult(res.rows, "synthetic", res.as_of, note, res.table, res.home), data)
    except AppError as exc:
        if exc.status < 500:
            raise
        reason2 = exc.detail
    except Exception as exc:  # noqa: BLE001
        log.exception("read view failed on the synthetic view too")
        reason2 = type(exc).__name__
    return {"source": "synthetic", "as_of": None, "degraded_reason": f"view unavailable ({reason}; synthetic: {reason2})",
            "data": empty()}


def body_dict(body: Any) -> dict[str, Any]:
    if body is None:
        return {}
    if not isinstance(body, dict):
        raise ValidationFailed("the request body must be a JSON object")
    return body


def flag(value: str | bool | None) -> bool:
    if isinstance(value, bool):
        return value
    return str(value or "").strip().lower() in ("1", "true", "yes", "on")
