"""One clock for the whole domain (UTC, timezone-aware). Workflow writes pass these values as SQL parameters
instead of calling ``now()`` in SQL, so SLA timing is testable by moving this clock."""
from __future__ import annotations

import datetime as dt

UTC = dt.timezone.utc


def now() -> dt.datetime:
    return dt.datetime.now(UTC).replace(microsecond=0)


def today() -> dt.date:
    return now().date()


def as_utc(value: dt.datetime | None) -> dt.datetime | None:
    """Normalise a datetime to timezone-aware UTC (naive values are taken as UTC)."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def hours_between(a: dt.datetime | None, b: dt.datetime | None) -> float | None:
    if a is None or b is None:
        return None
    return (as_utc(b) - as_utc(a)).total_seconds() / 3600.0  # type: ignore[operator]
