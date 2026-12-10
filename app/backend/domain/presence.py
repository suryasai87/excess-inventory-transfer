"""Who is looking at a request right now — in memory, TTL 30 s, single process (the app runs one worker).

``POST /api/requests/{id}/presence`` registers the acting identity as a viewer and answers every live viewer
(``since`` = when that viewer's current session on the request began)."""
from __future__ import annotations

import threading
import time
from typing import Any

from backend.core.jsonutil import iso_ts
from backend.domain import clock

TTL_S = 30.0
_lock = threading.Lock()
# request_id → email → (last_seen epoch, since datetime, display name)
_viewers: dict[str, dict[str, tuple[float, Any, str]]] = {}


def touch(request_id: str, email: str, display_name: str) -> dict[str, Any]:
    now = time.time()
    with _lock:
        room = _viewers.setdefault(request_id, {})
        for e in [e for e, v in room.items() if now - v[0] > TTL_S]:
            room.pop(e, None)
        prev = room.get(email)
        since = prev[1] if prev else clock.now()
        room[email] = (now, since, display_name)
        out = [{"email": e, "display_name": v[2], "since": iso_ts(v[1])}
               for e, v in sorted(room.items(), key=lambda kv: kv[1][1])]
        # forget empty rooms of other requests
        for rid in [r for r, vs in _viewers.items() if r != request_id and all(now - v[0] > TTL_S for v in vs.values())]:
            _viewers.pop(rid, None)
    return {"viewers": out}


def clear() -> None:
    with _lock:
        _viewers.clear()
