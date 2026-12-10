"""Who is calling — the signed-in user and, for demos, the directory persona they act as.

* **Real user**: on Databricks Apps the proxy authenticates the user and injects ``X-Forwarded-Email`` (and
  ``X-Forwarded-Preferred-Username``). Locally there is no proxy: ``EIT_LOCAL_USER`` (set by
  ``scripts/run_local.sh``) is used. On Apps a request without the header is anonymous — never the app SP.
* **Act as** (demo personas): ``X-EIT-Act-As: <person email>`` is honoured only when ``EIT_DEMO_PERSONAS`` is on
  **and** the email is an ACTIVE person in the app's directory (``<app_schema>.person``, cached ≤ 10 s; while the
  store is down or not seeded yet the seed directory from ``model/workflow_seed.yml`` is used). Anything else is
  ignored and the caller acts as themselves.

The acting identity (``Actor.email``) is what workflow permission checks and ``author``/``actor`` columns use;
``Actor.real_email`` is recorded next to it on every activity, audit and comment row and is what admin-only
endpoints check (``core.roles.require`` uses the real user).
"""
from __future__ import annotations

import logging
import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from fastapi import Request

from backend.core.config import get_settings

log = logging.getLogger("eit.identity")

EMAIL_RE = re.compile(r"^[^@\s\"'<>\\,;]+@[^@\s\"'<>\\,;]+\.[^@\s\"'<>\\,;]+$")
ANONYMOUS = "anonymous@unknown"
DIRECTORY_TTL_S = 10.0
ACT_AS_HEADER = "x-eit-act-as"


@dataclass(frozen=True, eq=False)
class Actor:
    """``email`` = acting identity (a persona when acting as one); ``real_email`` = the signed-in user."""

    email: str
    real_email: str = ""
    display_name: str | None = None
    person: dict[str, Any] | None = field(default=None)
    is_persona: bool = False

    def __post_init__(self) -> None:
        if not self.real_email:
            object.__setattr__(self, "real_email", self.email)

    @property
    def anonymous(self) -> bool:
        return self.email == ANONYMOUS or self.real_email == ANONYMOUS

    @property
    def function(self) -> str | None:
        return (self.person or {}).get("function")


def normalise_email(value: str | None) -> str:
    return (value or "").strip().strip('"').strip("'").lower()


def is_email(value: str | None) -> bool:
    return bool(value) and bool(EMAIL_RE.match(value or ""))


def _real_from_headers(get) -> tuple[str, str | None]:
    email = normalise_email(get("x-forwarded-email"))
    preferred = (get("x-forwarded-preferred-username") or "").strip()
    if not email and is_email(normalise_email(preferred)):
        email = normalise_email(preferred)
    if not email:
        settings = get_settings()
        email = settings.local_user if (settings.local_user and not settings.on_databricks_apps) else ANONYMOUS
    display = preferred if preferred and normalise_email(preferred) != email else None
    return email, display


# ---------------------------------------------------------------------------------------------- directory cache

_dir_lock = threading.Lock()
_dir_cache: dict[str, Any] = {"at": 0.0, "people": {}, "source": "seed", "error": None}


def _load_directory() -> tuple[dict[str, dict], str, str | None]:
    """``({email: person row}, "lakebase" | "seed", error)`` — never raises."""
    from backend.domain import people as people_mod

    try:
        rows = people_mod.load_directory_from_store()
        if rows:
            return {r["email"]: r for r in rows}, "lakebase", None
        reason = "the app schema has no people yet (seed pending)"
    except Exception as exc:  # noqa: BLE001 — store down: the seed directory keeps personas working
        reason = f"{type(exc).__name__}: {str(getattr(exc, 'detail', exc))[:160]}"
    seed_rows = people_mod.seed_directory()
    return {r["email"]: r for r in seed_rows}, "seed", reason


def directory() -> dict[str, dict]:
    """Every directory person (active and inactive), TTL-cached."""
    with _dir_lock:
        if time.time() - _dir_cache["at"] < DIRECTORY_TTL_S and _dir_cache["people"]:
            return dict(_dir_cache["people"])
    people, source, err = _load_directory()
    with _dir_lock:
        _dir_cache.update(at=time.time(), people=people, source=source, error=err)
    return dict(people)


def directory_source() -> str:
    directory()
    with _dir_lock:
        return str(_dir_cache["source"])


def invalidate_directory() -> None:
    with _dir_lock:
        _dir_cache.update(at=0.0)


# ---------------------------------------------------------------------------------------------- actor

def actor_from_headers(headers: "dict[str, str] | Request") -> Actor:
    """Resolve the real user and (when allowed) the act-as persona from request headers."""
    if isinstance(headers, Request):
        get = headers.headers.get
    else:
        lowered = {str(k).lower(): v for k, v in dict(headers).items()}
        get = lowered.get
    real, preferred = _real_from_headers(get)
    people = directory() if real != ANONYMOUS else {}
    real_person = people.get(real)
    wanted = normalise_email(get(ACT_AS_HEADER))
    if wanted and wanted != real and real != ANONYMOUS and get_settings().demo_personas:
        persona = people.get(wanted)
        if persona is not None and persona.get("active"):
            return Actor(email=wanted, real_email=real, display_name=persona.get("display_name"),
                         person=persona, is_persona=True)
    display = (real_person or {}).get("display_name") or preferred
    return Actor(email=real, real_email=real, display_name=display, person=real_person, is_persona=False)


def current_actor(request: Request) -> Actor:
    """FastAPI dependency: ``actor: Actor = Depends(current_actor)``."""
    return actor_from_headers(request)
