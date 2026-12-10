"""The people directory (``<app_schema>.person``): seed rows, store reads, ``Person`` serialisation and the governed
writes behind ``POST /api/people`` and ``PATCH /api/people/{email}``."""
from __future__ import annotations

import datetime as dt
from typing import Any

from psycopg import sql

from backend.core import audit, lakebase, writes
from backend.core.config import get_settings
from backend.core.errors import Conflict, Forbidden, NotFound, ValidationFailed
from backend.core.identity import Actor, invalidate_directory, is_email, normalise_email
from backend.core.jsonutil import clean, parse_date
from backend.domain import clock
from backend.domain import reference as ref

PERSON_FIELDS = ("email", "display_name", "title", "function", "franchise", "region", "active", "ooo_from", "ooo_to",
                 "delegate_email", "is_synthetic", "avatar_hue")


def t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def seed_people(today: dt.date | None = None) -> list[dict[str, Any]]:
    """Directory rows from ``model/workflow_seed.yml`` with out-of-office windows relative to ``today``."""
    today = today or clock.today()
    out = []
    for p in ref.seed_doc().get("people") or []:
        email = ref.qualify(p["email"])
        ooo_from = today + dt.timedelta(days=int(p["ooo_from_days"])) if p.get("ooo_from_days") is not None else None
        ooo_to = today + dt.timedelta(days=int(p["ooo_to_days"])) if p.get("ooo_to_days") is not None else None
        out.append({"email": email, "display_name": p.get("name") or email.split("@")[0], "title": p.get("title") or "",
                    "function": p["function"], "franchise": p.get("franchise"), "region": p.get("region"),
                    "active": bool(p.get("active", True)), "ooo_from": ooo_from, "ooo_to": ooo_to,
                    "delegate_email": ref.qualify(p.get("delegate")), "is_synthetic": True,
                    "avatar_hue": ref.avatar_hue(email or "")})
    return out


def seed_directory() -> list[dict[str, Any]]:
    return seed_people()


def load_directory_from_store() -> list[dict[str, Any]]:
    """All person rows from the app schema (raises when the store / table is unavailable)."""
    cols = sql.SQL(", ").join(sql.Identifier(c) for c in PERSON_FIELDS)
    with lakebase.connection(timeout=5.0) as conn:
        return lakebase.fetch_all(conn, sql.SQL("SELECT {} FROM {} ORDER BY email").format(cols, t("person")))


def out_of_office(p: dict[str, Any] | None, today: dt.date | None = None) -> bool:
    if not p:
        return False
    today = today or clock.today()
    a, b = parse_date(p.get("ooo_from")), parse_date(p.get("ooo_to"))
    if a is None and b is None:
        return False
    return (a is None or a <= today) and (b is None or today <= b)


def person_out(p: dict[str, Any], today: dt.date | None = None) -> dict[str, Any]:
    """``Person`` (types.ts) incl. the computed ``out_of_office``."""
    return {"email": p["email"], "display_name": p.get("display_name") or p["email"].split("@")[0],
            "title": p.get("title") or "", "function": p.get("function"), "franchise": p.get("franchise"),
            "region": p.get("region"), "active": bool(p.get("active", True)),
            "ooo_from": clean(parse_date(p.get("ooo_from"))), "ooo_to": clean(parse_date(p.get("ooo_to"))),
            "delegate_email": p.get("delegate_email"), "is_synthetic": bool(p.get("is_synthetic", True)),
            "avatar_hue": int(p.get("avatar_hue") if p.get("avatar_hue") is not None else ref.avatar_hue(p["email"])),
            "out_of_office": out_of_office(p, today)}


def person_ref(email: str | None, people: dict[str, dict]) -> dict[str, Any] | None:
    """``PersonRef`` — unknown emails still render (display name from the local part)."""
    if not email:
        return None
    p = people.get(email)
    if p is None:
        local = email.split("@")[0]
        return {"email": email, "display_name": local.replace(".", " ").title(), "title": "",
                "avatar_hue": ref.avatar_hue(email)}
    return {"email": email, "display_name": p.get("display_name") or email, "title": p.get("title") or "",
            "avatar_hue": int(p.get("avatar_hue") if p.get("avatar_hue") is not None else ref.avatar_hue(email))}


def name_of(email: str | None, people: dict[str, dict]) -> str:
    r = person_ref(email, people)
    return r["display_name"] if r else ""


# ---------------------------------------------------------------------------------------------- governance

def can_govern(actor: Actor) -> bool:
    """Directory / rule administration: the REAL user is admin or coordinator, or the acting persona is CoE."""
    from backend.core import roles

    if actor.anonymous:
        return False
    if roles.roles_of(actor.real_email) & {"admin", "coordinator"}:
        return True
    return actor.function == "COE"


def _reason(value: str | None) -> str:
    r = (value or "").strip()
    if len(r) < 3:
        raise ValidationFailed("a reason (at least 3 characters) is required for this change", code="reason_required")
    return r[:500]


def _opt(value: Any) -> str | None:
    v = (str(value).strip() if value is not None else "")
    return v or None


def create_person(actor: Actor, body: dict[str, Any]) -> dict[str, Any]:
    email = normalise_email(body.get("email"))
    if not is_email(email):
        raise ValidationFailed("enter a valid email address", code="invalid_email")
    name = (body.get("display_name") or "").strip()
    if not name:
        raise ValidationFailed("display_name is required")
    fn = (body.get("function") or "").strip().upper()
    if fn not in ref.FUNCTIONS:
        raise ValidationFailed(f"function must be one of {', '.join(ref.FUNCTIONS)}")
    region = _opt(body.get("region"))
    if region and region not in ref.REGION_ORDER:
        raise ValidationFailed(f"region must be one of {', '.join(ref.REGION_ORDER)}")
    reason = _reason(body.get("reason"))
    now = clock.now()
    with writes.transaction() as conn:
        if not can_govern(actor):
            raise Forbidden("adding people requires the admin or coordinator role")
        exists = conn.execute(sql.SQL("SELECT 1 FROM {} WHERE email = %s").format(t("person")), (email,)).fetchone()
        if exists:
            raise Conflict(f"{email} is already in the directory", code="duplicate")
        row = {"email": email, "display_name": name[:120], "title": (body.get("title") or "").strip()[:160],
               "function": fn, "franchise": _opt(body.get("franchise")), "region": region, "active": True,
               "ooo_from": None, "ooo_to": None, "delegate_email": None, "is_synthetic": False,
               "avatar_hue": ref.avatar_hue(email)}
        conn.execute(sql.SQL("INSERT INTO {} (email, display_name, title, function, franchise, region, active, "
                             "is_synthetic, avatar_hue, created_at, updated_at) VALUES (%s, %s, %s, %s, %s, %s, true, "
                             "false, %s, %s, %s)").format(t("person")),
                     (email, row["display_name"], row["title"], fn, row["franchise"], region, row["avatar_hue"], now, now))
        audit.record(conn, actor.email, "person.create", "person", email, after=row, reason=reason,
                     real_user=actor.real_email)
    invalidate_directory()
    return person_out(row)


def update_person(actor: Actor, email: str, body: dict[str, Any]) -> dict[str, Any]:
    email = normalise_email(email)
    reason = _reason(body.get("reason"))
    changes: dict[str, Any] = {}
    if "title" in body and body["title"] is not None:
        changes["title"] = str(body["title"]).strip()[:160]
    if "active" in body and body["active"] is not None:
        changes["active"] = bool(body["active"])
    for key in ("ooo_from", "ooo_to"):
        if key in body:
            raw = body[key]
            d = parse_date(raw) if raw not in (None, "") else None
            if raw not in (None, "") and d is None:
                raise ValidationFailed(f"{key} must be an ISO date (YYYY-MM-DD)")
            changes[key] = d
    if "delegate_email" in body:
        d = normalise_email(body.get("delegate_email")) or None
        if d and not is_email(d):
            raise ValidationFailed("delegate_email must be an email")
        if d == email:
            raise ValidationFailed("a person cannot delegate to themselves")
        changes["delegate_email"] = d
    if not changes:
        raise ValidationFailed("nothing to change (title, active, ooo_from, ooo_to, delegate_email)")
    self_only = set(changes) <= {"ooo_from", "ooo_to", "delegate_email"}
    now = clock.now()
    with writes.transaction() as conn:
        governs = can_govern(actor)
        if not governs and not (self_only and actor.email == email and not actor.anonymous):
            raise Forbidden("you may change only your own out-of-office and delegate (admins / coordinators: anyone)")
        cols = sql.SQL(", ").join(sql.Identifier(c) for c in PERSON_FIELDS)
        before = lakebase.fetch_all(conn, sql.SQL("SELECT {} FROM {} WHERE email = %s FOR UPDATE").format(
            cols, t("person")), (email,))
        if not before:
            raise NotFound(f"no person {email}")
        cur = dict(before[0])
        merged = {**cur, **changes}
        if merged.get("ooo_from") and merged.get("ooo_to") and merged["ooo_from"] > merged["ooo_to"]:
            raise ValidationFailed("ooo_from must be on or before ooo_to")
        if changes.get("delegate_email"):
            d = conn.execute(sql.SQL("SELECT active FROM {} WHERE email = %s").format(t("person")),
                             (changes["delegate_email"],)).fetchone()
            if not d or not d[0]:
                raise ValidationFailed("the delegate must be an active person in the directory", code="invalid_delegate")
        sets = sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(k)) for k in changes)
        conn.execute(sql.SQL("UPDATE {} SET {}, updated_at = %s WHERE email = %s").format(t("person"), sets),
                     (*changes.values(), now, email))
        audit.record(conn, actor.email, "person.update", "person", email,
                     before={k: cur.get(k) for k in changes}, after=changes, reason=reason, real_user=actor.real_email)
    invalidate_directory()
    return person_out(merged)
