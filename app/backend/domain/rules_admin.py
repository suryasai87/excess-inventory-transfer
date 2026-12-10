"""Routing administration: rules + coverage, versioned rule writes (reason required, ``version + 1``, append-only
``routing_rule_version`` row, audit), insights and applying an insight's suggestion, and the routing preview."""
from __future__ import annotations

import re
from typing import Any

from psycopg import sql
from psycopg.types.json import Jsonb

from backend.core import audit, lakebase, writes
from backend.core.config import get_settings
from backend.core.errors import Conflict, Forbidden, NotFound, ValidationFailed
from backend.core.identity import Actor, invalidate_directory, normalise_email
from backend.domain import clock, routing
from backend.domain import reference as ref
from backend.domain.people import can_govern, person_ref
from backend.domain.repo import PgRepo
from backend.domain.seed import rule_snapshot
from backend.domain.views import num, ts

RULE_FIELDS = ("stage", "franchise", "source_region", "dest_region", "min_value_usd", "max_value_usd", "approver_email",
               "backup_email", "sla_hours", "priority", "active", "notes")
_RULE_ID = re.compile(r"^RR-(FIN|TRD|IBP)-[0-9]{3}$")
STAGE_PREFIX = {"FINANCE": "FIN", "TRADE": "TRD", "IBP": "IBP"}


def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def franchises_regions(repo) -> tuple[list[str], list[str]]:
    franchises = list(ref.franchise_order())
    for r in repo.rules():
        if r.get("franchise") not in (None, "*") and r["franchise"] not in franchises:
            franchises.append(r["franchise"])
    return franchises, list(ref.REGION_ORDER)


def rule_out(r: dict, people: dict[str, dict], flags: list[str]) -> dict[str, Any]:
    sla = r.get("sla_hours")
    return {"rule_id": r["rule_id"], "stage": r["stage"], "franchise": r.get("franchise") or "*",
            "source_region": r.get("source_region") or "*", "dest_region": r.get("dest_region") or "*",
            "min_value_usd": num(r.get("min_value_usd")),
            "max_value_usd": num(r["max_value_usd"]) if r.get("max_value_usd") is not None else None,
            "approver_email": r["approver_email"], "approver": person_ref(r["approver_email"], people),
            "backup_email": r.get("backup_email"),
            "sla_hours": int(sla) if sla else ref.stage_defaults().get(r["stage"], 48),
            "priority": int(r.get("priority") if r.get("priority") is not None else 100), "active": bool(r.get("active", True)),
            "notes": r.get("notes") or "", "version": int(r.get("version") or 1), "updated_by": r.get("updated_by"),
            "updated_at": ts(r.get("updated_at")), "flags": flags}


def _flags(repo) -> dict[str, list[str]]:
    rules, people = repo.rules(), repo.people_map()
    today = clock.today()
    fr, rg = franchises_regions(repo)
    amb = {r["rule_id"] for pair in routing.ambiguous_pairs(rules, people, today, fr, rg) for r in pair}
    return routing.rule_flags(rules, people, today, amb)


def rules_view(repo, stage: str | None = None) -> dict[str, Any]:
    rules, people = repo.rules(), repo.people_map()
    fr, rg = franchises_regions(repo)
    flags = _flags(repo)
    rows = [rule_out(r, people, flags.get(r["rule_id"], [])) for r in rules if not stage or r["stage"] == stage.upper()]
    order = {s: i for i, s in enumerate(ref.STAGES)}
    rows.sort(key=lambda r: (order.get(r["stage"], 9), r["priority"], r["rule_id"]))
    return {"rules": rows, "coverage": routing.coverage(rules, people, clock.today(), fr, rg)}


def history_view(repo, rule_id: str) -> list[dict[str, Any]]:
    versions = repo.rule_versions(rule_id)
    if not versions and not any(r["rule_id"] == rule_id for r in repo.rules()):
        raise NotFound(f"no routing rule {rule_id}")
    return [{"rule_id": v["rule_id"], "version": int(v["version"]), "snapshot": v.get("snapshot") or {},
             "changed_by": v["changed_by"], "real_user": v.get("real_user"), "changed_at": ts(v["changed_at"]),
             "reason": v["reason"]} for v in versions]


def open_steps(repo) -> list[dict[str, Any]]:
    out = []
    for r in repo.requests():
        if r["status"] != "IN_REVIEW":
            continue
        for s in repo.steps_by_request().get(r["request_id"], []):
            if s["status"] in ("PENDING", "INFO_REQUESTED", "WAITING"):
                out.append({"request_id": r["request_id"], "stage": s["stage"], "rule_id": s.get("rule_id"),
                            "assignee_email": s["assignee_email"], "status": s["status"]})
    return out


def insights_list(repo) -> list[dict[str, Any]]:
    fr, rg = franchises_regions(repo)
    return routing.insights(repo.rules(), repo.people_map(), clock.today(), fr, rg, open_steps(repo), repo.reroutes(),
                            repo.known_rule_ids())


def insights_view(repo, legacy_causes: list[dict]) -> dict[str, Any]:
    from backend.domain.views import reroute_out

    people = repo.people_map()
    return {"insights": insights_list(repo),
            "reroutes": [reroute_out(e, people) for e in sorted(repo.reroutes(), key=lambda e: str(e["created_at"]),
                                                                reverse=True)],
            "legacy_causes": legacy_causes}


def preview(repo, body: dict[str, Any]) -> list[dict[str, Any]]:
    try:
        value = float(body.get("value_usd"))
    except (TypeError, ValueError):
        raise ValidationFailed("value_usd must be a number") from None
    req = {"franchise": body.get("franchise") or "*", "source_region": body.get("source_region") or "*",
           "dest_region": body.get("dest_region") or "*", "value_usd": value}
    return [routing.public_decision(d) for d in routing.resolve(req, repo.rules(), repo.people_map(), clock.today())]


# ---------------------------------------------------------------------------------------------- writes

def _reason(value: Any) -> str:
    r = (value or "").strip() if isinstance(value, str) else ""
    if len(r) < 3:
        raise ValidationFailed("a reason (at least 3 characters) is required for every rule change", code="reason_required")
    return r[:500]


def _clean_rule(body: dict[str, Any], base: dict[str, Any] | None = None) -> dict[str, Any]:
    """Validate rule fields (merged over ``base`` for an update) — pure 400 checks."""
    out = dict(base or {})
    for k in RULE_FIELDS:
        if k in body:
            out[k] = body[k]
    stage = str(out.get("stage") or "").upper()
    if stage not in ref.STAGES:
        raise ValidationFailed(f"stage must be one of {', '.join(ref.STAGES)}")
    out["stage"] = stage
    for k in ("franchise", "source_region", "dest_region"):
        v = out.get(k)
        out[k] = (str(v).strip() if v not in (None, "") else "*") or "*"
    for k in ("source_region", "dest_region"):
        if out[k] != "*" and out[k] not in ref.REGION_ORDER:
            raise ValidationFailed(f"{k} must be * or one of {', '.join(ref.REGION_ORDER)}")
    try:
        out["min_value_usd"] = float(out.get("min_value_usd") or 0)
        out["max_value_usd"] = float(out["max_value_usd"]) if out.get("max_value_usd") not in (None, "") else None
    except (TypeError, ValueError):
        raise ValidationFailed("min_value_usd / max_value_usd must be numbers") from None
    if out["min_value_usd"] < 0 or (out["max_value_usd"] is not None and out["max_value_usd"] <= out["min_value_usd"]):
        raise ValidationFailed("the value band needs 0 ≤ min_value_usd < max_value_usd")
    out["approver_email"] = normalise_email(out.get("approver_email"))
    if not out["approver_email"]:
        raise ValidationFailed("approver_email is required")
    out["backup_email"] = normalise_email(out.get("backup_email")) or None
    if out["backup_email"] == out["approver_email"]:
        raise ValidationFailed("the backup must differ from the approver")
    sla = out.get("sla_hours")
    if sla in (None, ""):
        out["sla_hours"] = None
    else:
        try:
            out["sla_hours"] = int(sla)
        except (TypeError, ValueError):
            raise ValidationFailed("sla_hours must be a whole number of hours") from None
        if not 1 <= out["sla_hours"] <= 720:
            raise ValidationFailed("sla_hours must be between 1 and 720")
    try:
        out["priority"] = int(out.get("priority") if out.get("priority") is not None else 100)
    except (TypeError, ValueError):
        raise ValidationFailed("priority must be a whole number") from None
    out["active"] = bool(out.get("active", True))
    out["notes"] = str(out.get("notes") or "")[:500]
    return out


def _check_people(conn, rule: dict[str, Any]) -> None:
    for k in ("approver_email", "backup_email"):
        email = rule.get(k)
        if not email:
            continue
        row = conn.execute(sql.SQL("SELECT active FROM {} WHERE email = %s").format(_t("person")), (email,)).fetchone()
        if row is None:
            raise ValidationFailed(f"{k} {email} is not in the directory — add the person first", code="unknown_person")
        if k == "approver_email" and not row[0] and rule.get("active"):
            raise ValidationFailed(f"{email} is inactive — pick an active approver", code="inactive_person")


def _write_version(conn, rule: dict[str, Any], actor: Actor, reason: str) -> None:
    conn.execute(sql.SQL("INSERT INTO {} (rule_id, version, snapshot, changed_by, real_user, changed_at, reason) "
                         "VALUES (%s, %s, %s, %s, %s, %s, %s)").format(_t("routing_rule_version")),
                 (rule["rule_id"], rule["version"], Jsonb(rule_snapshot(rule)), actor.email, actor.real_email,
                  rule["updated_at"], reason))


def _insert_rule(conn, actor: Actor, rule: dict[str, Any], reason: str, action: str) -> dict[str, Any]:
    _check_people(conn, rule)
    existing = conn.execute(sql.SQL("SELECT 1 FROM {} WHERE rule_id = %s").format(_t("routing_rule")),
                            (rule["rule_id"],)).fetchone()
    if existing:
        raise Conflict(f"{rule['rule_id']} already exists", code="duplicate")
    prior = conn.execute(sql.SQL("SELECT max(version) FROM {} WHERE rule_id = %s").format(_t("routing_rule_version")),
                         (rule["rule_id"],)).fetchone()[0]
    rule = dict(rule, version=int(prior or 0) + 1, updated_by=actor.email, updated_at=clock.now())
    cols = ("rule_id",) + RULE_FIELDS + ("version", "updated_by", "updated_at")
    conn.execute(sql.SQL("INSERT INTO {} ({}) VALUES ({})").format(
        _t("routing_rule"), sql.SQL(", ").join(sql.Identifier(c) for c in cols),
        sql.SQL(", ").join(sql.Placeholder() for _ in cols)), tuple(rule[c] for c in cols))
    _write_version(conn, rule, actor, reason)
    audit.record(conn, actor.email, action, "routing_rule", rule["rule_id"], after=rule_snapshot(rule), reason=reason,
                 real_user=actor.real_email)
    return rule


def _update_rule(conn, actor: Actor, current: dict[str, Any], changes: dict[str, Any], reason: str,
                 action: str) -> dict[str, Any]:
    merged = _clean_rule(changes, current)
    if merged["stage"] != current["stage"]:
        raise ValidationFailed("a rule's stage cannot change — create a new rule instead")
    _check_people(conn, merged)
    merged.update(rule_id=current["rule_id"], version=int(current["version"]) + 1, updated_by=actor.email,
                  updated_at=clock.now())
    sets = sql.SQL(", ").join(sql.SQL("{} = %s").format(sql.Identifier(c)) for c in RULE_FIELDS + ("version", "updated_by",
                                                                                                   "updated_at"))
    conn.execute(sql.SQL("UPDATE {} SET {} WHERE rule_id = %s").format(_t("routing_rule"), sets),
                 (*(merged[c] for c in RULE_FIELDS + ("version", "updated_by", "updated_at")), current["rule_id"]))
    _write_version(conn, merged, actor, reason)
    audit.record(conn, actor.email, action, "routing_rule", current["rule_id"], before=rule_snapshot(current),
                 after=rule_snapshot(merged), reason=reason, real_user=actor.real_email)
    return merged


def _lock_rule(conn, rule_id: str) -> dict[str, Any]:
    rows = lakebase.fetch_all(conn, sql.SQL("SELECT * FROM {} WHERE rule_id = %s FOR UPDATE").format(_t("routing_rule")),
                              (rule_id,))
    if not rows:
        raise NotFound(f"no routing rule {rule_id}")
    return rows[0]


def _out(conn, rule_id: str) -> dict[str, Any]:
    repo = PgRepo(conn)
    flags = _flags(repo)
    r = next(x for x in repo.rules() if x["rule_id"] == rule_id)
    return rule_out(r, repo.people_map(), flags.get(rule_id, []))


def create_rule(actor: Actor, body: dict[str, Any]) -> dict[str, Any]:
    reason = _reason(body.get("reason"))
    rule = _clean_rule(body)
    rid = (body.get("rule_id") or "").strip().upper() or None
    if rid and (not _RULE_ID.match(rid) or rid.split("-")[1] != STAGE_PREFIX[rule["stage"]]):
        raise ValidationFailed(f"rule_id must look like RR-{STAGE_PREFIX[rule['stage']]}-nnn")
    with writes.transaction() as conn:
        if not can_govern(actor):
            raise Forbidden("changing routing rules requires the admin or coordinator role")
        if rid is None:
            rid = routing.next_rule_id(rule["stage"], PgRepo(conn).known_rule_ids())
        _insert_rule(conn, actor, dict(rule, rule_id=rid), reason, "rule.create")
        out = _out(conn, rid)
    invalidate_directory()
    return out


def update_rule(actor: Actor, rule_id: str, body: dict[str, Any]) -> dict[str, Any]:
    reason = _reason(body.get("reason"))
    ev = body.get("expected_version")
    try:
        expected = int(ev) if ev is not None and not isinstance(ev, bool) else None
    except (TypeError, ValueError):
        expected = None
    if expected is None:
        raise ValidationFailed("expected_version is required", code="expected_version_required")
    changes = {k: body[k] for k in RULE_FIELDS if k in body}
    if not changes:
        raise ValidationFailed("nothing to change")
    with writes.transaction() as conn:
        if not can_govern(actor):
            raise Forbidden("changing routing rules requires the admin or coordinator role")
        current = _lock_rule(conn, rule_id)
        if int(current["version"]) != expected:
            raise Conflict(f"{rule_id} changed since you loaded it (version {current['version']})",
                           code="version_conflict", extra={"current_version": int(current["version"])})
        _update_rule(conn, actor, current, changes, reason, "rule.update")
        return _out(conn, rule_id)


def apply_insight(actor: Actor, insight_id: str | None, reason: str | None) -> dict[str, Any]:
    if not insight_id:
        raise ValidationFailed("insight_id is required")
    why = _reason(reason)
    with writes.transaction() as conn:
        if not can_govern(actor):
            raise Forbidden("applying routing insights requires the admin or coordinator role")
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (7_420_261_211,))
        repo = PgRepo(conn)
        insight = next((i for i in insights_list(repo) if i["insight_id"] == insight_id), None)
        if insight is None:
            raise Conflict("this insight no longer applies — reload the insights", code="insight_stale")
        sugg = insight.get("suggestion")
        if not sugg:
            raise Conflict("this insight is informational — there is nothing to apply", code="insight_not_actionable")
        text = f"{why} (insight {insight_id})"
        if sugg["action"] == "create_rule":
            rule = _clean_rule(sugg["rule"])
            rule["rule_id"] = sugg["rule"]["rule_id"]
            _insert_rule(conn, actor, rule, text, "rule.create")
            rid = rule["rule_id"]
        else:
            rid = sugg["rule_id"]
            current = _lock_rule(conn, rid)
            _update_rule(conn, actor, current, dict(sugg.get("changes") or {}), text,
                         "rule.deactivate" if sugg["action"] == "deactivate_rule" else "rule.update")
        out = _out(conn, rid)
    return {"applied": out, "insight_id": insight_id}
