"""The shipped snapshot tier — ``data/snapshot/<table>.json`` (``{table, as_of, rows}``) exported from the same
deterministic generator the setup job writes to Unity Catalog (``scripts/export_snapshot.py``).

Files are loaded lazily, once per process (re-read when the file changes), and treated as read-only. A missing
or corrupt file reads as ``[]`` — never an exception.
"""
from __future__ import annotations

import json
import logging
import threading
from pathlib import Path

from backend.core.config import get_settings

log = logging.getLogger("eit.snapshot")

_cache: dict[str, tuple[float, list[dict], str | None]] = {}
_lock = threading.Lock()


def snapshot_dir() -> Path:
    return Path(get_settings().snapshot_dir)


def path_for(table: str) -> Path:
    return snapshot_dir() / f"{table}.json"


def available(table: str) -> bool:
    return path_for(table).is_file()


def _read(table: str) -> tuple[list[dict], str | None]:
    path = path_for(table)
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return [], None
    key = str(path)
    with _lock:
        hit = _cache.get(key)
        if hit and hit[0] == mtime:
            return hit[1], hit[2]
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
        rows = doc["rows"] if isinstance(doc, dict) else doc
        as_of = str(doc.get("as_of")) if isinstance(doc, dict) and doc.get("as_of") else None
        if not isinstance(rows, list):
            raise ValueError("snapshot is not a list of rows")
    except Exception:  # noqa: BLE001 — a corrupt file must never break a read
        log.exception("unreadable snapshot %s", path)
        rows, as_of = [], None
    with _lock:
        _cache[key] = (mtime, rows, as_of)
    return rows, as_of


def load(table: str) -> list[dict]:
    """All rows of a snapshot table (``[]`` when there is no file)."""
    return _read(table)[0]


def table_as_of(table: str) -> str | None:
    return _read(table)[1]


def tables() -> list[str]:
    try:
        return sorted(p.stem for p in snapshot_dir().glob("*.json"))
    except OSError:
        return []


def as_of() -> str | None:
    """The snapshot date (the oldest table's ``as_of``)."""
    dates = [d for d in (table_as_of(t) for t in tables()) if d]
    return min(dates) if dates else None


def clear_cache() -> None:
    with _lock:
        _cache.clear()
