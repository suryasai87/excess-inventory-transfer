"""The routing engine (CONTRACT §5) — pure functions over rules + people, no I/O, golden-tested.

``resolve(request_like, rules, people, today)`` returns one ``RouteDecision`` per stage (FINANCE, TRADE, IBP):

1. candidates = active rules of the stage whose franchise / source_region / dest_region equal the request's value
   or ``*``, and ``min_value_usd <= value_usd < (max_value_usd or ∞)``;
2. order by ``priority`` ASC, specificity DESC (non-``*`` dimensions + 1 for a bounded value band), ``rule_id``;
3. no candidate → the CoE fallback queue (``ROUTING_GAP``);
4. top two equal on (priority, specificity) with different approvers → ``AMBIGUOUS_RULES`` (winner still first);
5. winner's approver inactive → backup (if active) else fallback (``INACTIVE_APPROVER``, ``backup_inactive``);
6. chosen person out of office today → their delegate (if active) else the rule's backup else fallback
   (``OUT_OF_OFFICE``, ``delegate_ooo``);
7. SLA hours = rule.sla_hours or the stage default.

Also here: ``coverage`` (probe every franchise × region) and ``insights`` (rule-fix suggestions).
"""
from __future__ import annotations

import datetime as dt
from collections import Counter, defaultdict
from typing import Any, Iterable

from backend.core.jsonutil import parse_date
from backend.domain import reference as ref

WILD = "*"
PROBE_VALUE_USD = 100_000.0
WARNING_TEXT = {
    "ROUTING_GAP": "No routing rule covers this combination — sent to the CoE routing queue.",
    "AMBIGUOUS_RULES": "Two rules tie on priority and specificity with different approvers.",
    "INACTIVE_APPROVER": "The rule's approver is inactive.",
    "OUT_OF_OFFICE": "The approver is out of office today.",
}


# ---------------------------------------------------------------------------------------------- helpers

def _num(v: Any, default: float | None = 0.0) -> float | None:
    if v is None:
        return default
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def specificity(rule: dict[str, Any]) -> int:
    dims = sum(1 for k in ("franchise", "source_region", "dest_region") if (rule.get(k) or WILD) != WILD)
    bounded = rule.get("max_value_usd") is not None or (_num(rule.get("min_value_usd")) or 0) > 0
    return dims + (1 if bounded else 0)


def matches(rule: dict[str, Any], req: dict[str, Any]) -> bool:
    for k in ("franchise", "source_region", "dest_region"):
        rv = rule.get(k) or WILD
        if rv != WILD and rv != req.get(k):
            return False
    value = _num(req.get("value_usd")) or 0.0
    lo = _num(rule.get("min_value_usd")) or 0.0
    hi = _num(rule.get("max_value_usd"), None)
    return lo <= value and (hi is None or value < hi)


def candidates(stage: str, req: dict[str, Any], rules: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    out = [r for r in rules if r.get("stage") == stage and r.get("active", True) and matches(r, req)]
    out.sort(key=lambda r: (int(r.get("priority") if r.get("priority") is not None else 100), -specificity(r),
                            str(r["rule_id"])))
    return out


def out_of_office(person: dict[str, Any] | None, today: dt.date) -> bool:
    if not person:
        return False
    a, b = parse_date(person.get("ooo_from")), parse_date(person.get("ooo_to"))
    if a is None and b is None:
        return False
    return (a is None or a <= today) and (b is None or today <= b)


def _active(person: dict[str, Any] | None) -> bool:
    return bool(person) and bool(person.get("active", True))


def _name(email: str | None, people: dict[str, dict]) -> str:
    if not email:
        return "—"
    p = people.get(email)
    return (p or {}).get("display_name") or email.split("@")[0]


def _dim(v: str | None) -> str:
    return "any" if not v or v == WILD else v


def _band(rule: dict[str, Any]) -> str:
    lo = _num(rule.get("min_value_usd")) or 0.0
    hi = _num(rule.get("max_value_usd"), None)

    def k(x: float) -> str:
        return f"${x / 1000:,.0f}k" if x < 1_000_000 else f"${x / 1_000_000:,.1f}M"

    if hi is not None and lo > 0:
        return f" · {k(lo)}–{k(hi)}"
    if hi is not None:
        return f" · < {k(hi)}"
    if lo > 0:
        return f" · ≥ {k(lo)}"
    return ""


def rule_label(rule: dict[str, Any]) -> str:
    """``RR-FIN-002 (Orthopaedics · EMEA → any)``."""
    return (f"{rule['rule_id']} ({_dim(rule.get('franchise'))} · {_dim(rule.get('source_region'))} → "
            f"{_dim(rule.get('dest_region'))}{_band(rule)})")


def _date(d: dt.date | None) -> str:
    return f"{d.day} {d.strftime('%b')}" if d else ""


# ---------------------------------------------------------------------------------------------- resolve

def resolve_stage(stage: str, req: dict[str, Any], rules: list[dict[str, Any]], people: dict[str, dict],
                  today: dt.date, *, fallback_email: str | None = None,
                  stage_sla: dict[str, int] | None = None) -> dict[str, Any]:
    fallback = fallback_email or ref.fallback_queue_email()
    defaults = stage_sla or ref.stage_defaults()
    seq = ref.STAGE_SEQ[stage]
    cands = candidates(stage, req, rules)
    warnings: list[dict[str, str]] = []
    cand_out = [{"rule_id": r["rule_id"], "approver_email": r.get("approver_email"),
                 "priority": int(r.get("priority") if r.get("priority") is not None else 100),
                 "specificity": specificity(r)} for r in cands]

    def warn(code: str, message: str | None = None) -> None:
        if not any(w["code"] == code for w in warnings):
            warnings.append({"code": code, "message": message or WARNING_TEXT[code]})

    if not cands:
        warn("ROUTING_GAP", f"No {ref.stage_label(stage)} rule covers {_dim(req.get('franchise'))} · "
                            f"{_dim(req.get('source_region'))} → {_dim(req.get('dest_region'))} — sent to the CoE "
                            "routing queue.")
        expl = (f"No {stage} rule covers {_dim(req.get('franchise'))} · {_dim(req.get('source_region'))} → "
                f"{_dim(req.get('dest_region'))} → CoE routing queue {_name(fallback, people)}")
        return {"stage": stage, "seq": seq, "assignee_email": fallback, "assignee_name": _name(fallback, people),
                "assigned_via": "fallback_queue", "rule_id": None, "rule_version": None,
                "sla_hours": int(defaults.get(stage, 48)), "warnings": warnings, "explanation": expl,
                "candidates": cand_out, "rule_approver_email": None}

    win = cands[0]
    text = f"{rule_label(win)} → {_name(win.get('approver_email'), people)}"
    if len(cands) > 1:
        second = cands[1]
        tie = (cand_out[0]["priority"], cand_out[0]["specificity"]) == (cand_out[1]["priority"], cand_out[1]["specificity"])
        if tie and second.get("approver_email") != win.get("approver_email"):
            warn("AMBIGUOUS_RULES", f"{win['rule_id']} and {second['rule_id']} tie at priority {cand_out[0]['priority']} "
                                    f"with different approvers — {win['rule_id']} wins on rule id.")
            text += f" (ties with {second['rule_id']} → {_name(second.get('approver_email'), people)} — ambiguous)"

    assignee = win.get("approver_email")
    via = "rule"
    backup = win.get("backup_email")
    if not _active(people.get(assignee)):
        if backup and _active(people.get(backup)):
            assignee, how = backup, f"backup {_name(backup, people)}"
        else:
            assignee, how = fallback, f"CoE routing queue {_name(fallback, people)}"
        warn("INACTIVE_APPROVER", f"{_name(win.get('approver_email'), people)} is inactive — routed to {how}.")
        text += f", inactive → {how}"
        via = "backup_inactive"

    chosen = people.get(assignee)
    if out_of_office(chosen, today):
        until = parse_date((chosen or {}).get("ooo_to"))
        delegate = (chosen or {}).get("delegate_email")
        away = "out of office" + (f" until {_date(until)}" if until else "")
        if delegate and _active(people.get(delegate)) and not out_of_office(people.get(delegate), today):
            new, how = delegate, f"delegate {_name(delegate, people)}"
        elif backup and backup != assignee and _active(people.get(backup)) and not out_of_office(people.get(backup), today):
            new, how = backup, f"rule backup {_name(backup, people)}"
        else:
            new, how = fallback, f"CoE routing queue {_name(fallback, people)}"
        warn("OUT_OF_OFFICE", f"{_name(assignee, people)} is {away} — routed to {how}.")
        if via == "backup_inactive":
            text += f" ({_name(assignee, people)} {away}) → {how}"
        else:
            text += f", {away} → {how}"
        assignee, via = new, "delegate_ooo"

    sla = win.get("sla_hours")
    return {"stage": stage, "seq": seq, "assignee_email": assignee, "assignee_name": _name(assignee, people),
            "assigned_via": via, "rule_id": win["rule_id"], "rule_version": int(win.get("version") or 1),
            "sla_hours": int(sla) if sla else int(defaults.get(stage, 48)), "warnings": warnings,
            "explanation": text, "candidates": cand_out, "rule_approver_email": win.get("approver_email")}


def resolve(request_like: dict[str, Any], rules: list[dict[str, Any]], people: dict[str, dict],
            today: dt.date, *, fallback_email: str | None = None,
            stage_sla: dict[str, int] | None = None) -> list[dict[str, Any]]:
    """One RouteDecision per stage, in stage order. ``rule_approver_email`` is an internal extra (the approver the
    winning rule names, before corrections) — ``public_decision`` strips it for the API."""
    return [resolve_stage(s, request_like, rules, people, today, fallback_email=fallback_email, stage_sla=stage_sla)
            for s in ref.STAGES]


PUBLIC_DECISION_KEYS = ("stage", "seq", "assignee_email", "assignee_name", "assigned_via", "rule_id", "rule_version",
                        "sla_hours", "warnings", "explanation", "candidates")


def public_decision(d: dict[str, Any]) -> dict[str, Any]:
    return {k: d[k] for k in PUBLIC_DECISION_KEYS}


# ---------------------------------------------------------------------------------------------- coverage

def probe(stage: str, franchise: str, region: str) -> dict[str, Any]:
    """FINANCE probes the source region, TRADE the destination region (franchise ``*``), IBP the destination."""
    if stage == "FINANCE":
        return {"franchise": franchise, "source_region": region, "dest_region": WILD, "value_usd": PROBE_VALUE_USD}
    if stage == "TRADE":
        return {"franchise": WILD, "source_region": WILD, "dest_region": region, "value_usd": PROBE_VALUE_USD}
    return {"franchise": franchise, "source_region": WILD, "dest_region": region, "value_usd": PROBE_VALUE_USD}


def coverage(rules: list[dict[str, Any]], people: dict[str, dict], today: dt.date, franchises: list[str],
             regions: list[str]) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    for stage in ref.STAGES:
        cells = []
        rows = [WILD] if stage == "TRADE" else franchises
        for f in rows:
            for r in regions:
                d = resolve_stage(stage, probe(stage, f, r), rules, people, today)
                cells.append({"franchise": f, "region": r, "assignee_email": d["assignee_email"],
                              "assignee_name": d["assignee_name"], "rule_id": d["rule_id"],
                              "warnings": [w["code"] for w in d["warnings"]]})
        out[stage] = cells
    return out


def rule_flags(rules: list[dict[str, Any]], people: dict[str, dict], today: dt.date,
               ambiguous_ids: set[str]) -> dict[str, list[str]]:
    flags: dict[str, list[str]] = {}
    for r in rules:
        f: list[str] = []
        if r.get("active", True):
            approver = people.get(r.get("approver_email"))
            if not _active(approver):
                f.append("INACTIVE_APPROVER")
            elif out_of_office(approver, today):
                f.append("OUT_OF_OFFICE")
            if r["rule_id"] in ambiguous_ids:
                f.append("AMBIGUOUS_RULES")
        flags[r["rule_id"]] = f
    return flags


def ambiguous_pairs(rules: list[dict[str, Any]], people: dict[str, dict], today: dt.date, franchises: list[str],
                    regions: list[str]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """Pairs of active rules that tie (priority, specificity) for some probe or share an identical scope."""
    seen: dict[tuple[str, str], tuple[dict, dict]] = {}
    for stage in ref.STAGES:
        rows = [WILD] if stage == "TRADE" else franchises
        for f in rows:
            for r in regions:
                cands = candidates(stage, probe(stage, f, r), rules)
                if len(cands) > 1 and cands[0].get("approver_email") != cands[1].get("approver_email") and \
                        (int(cands[0].get("priority") or 100), specificity(cands[0])) == \
                        (int(cands[1].get("priority") or 100), specificity(cands[1])):
                    key = tuple(sorted((cands[0]["rule_id"], cands[1]["rule_id"])))
                    seen.setdefault(key, (cands[0], cands[1]))  # type: ignore[arg-type]
    active = [r for r in rules if r.get("active", True)]
    for i, a in enumerate(active):
        for b in active[i + 1:]:
            same = all((a.get(k) or WILD) == (b.get(k) or WILD) for k in ("stage", "franchise", "source_region", "dest_region"))
            same = same and _num(a.get("min_value_usd")) == _num(b.get("min_value_usd")) and \
                _num(a.get("max_value_usd"), None) == _num(b.get("max_value_usd"), None)
            if same and int(a.get("priority") or 100) == int(b.get("priority") or 100) and \
                    a.get("approver_email") != b.get("approver_email"):
                key = tuple(sorted((a["rule_id"], b["rule_id"])))
                seen.setdefault(key, (a, b))  # type: ignore[arg-type]
    return list(seen.values())


# ---------------------------------------------------------------------------------------------- insights

def next_rule_id(stage: str, existing_ids: Iterable[str]) -> str:
    prefix = {"FINANCE": "RR-FIN-", "TRADE": "RR-TRD-", "IBP": "RR-IBP-"}[stage]
    nums = [int(i[len(prefix):]) for i in existing_ids if i.startswith(prefix) and i[len(prefix):].isdigit()]
    return f"{prefix}{(max(nums) if nums else 0) + 1:03d}"


def _ts(v: Any) -> str:
    return str(v or "")


def insights(rules: list[dict[str, Any]], people: dict[str, dict], today: dt.date, franchises: list[str],
             regions: list[str], open_steps: list[dict[str, Any]], reroutes: list[dict[str, Any]],
             known_rule_ids: Iterable[str] = ()) -> list[dict[str, Any]]:
    """Rule-fix suggestions (CONTRACT §5), recomputed on demand. ``open_steps``: active / waiting steps of open
    requests (``request_id, stage, rule_id, assignee_email``); ``reroutes``: reroute_event rows."""
    by_id = {r["rule_id"]: r for r in rules}
    all_ids = set(by_id) | set(known_rule_ids)
    out: list[dict[str, Any]] = []

    def affected(rule_ids: set[str], assignee: str | None = None) -> list[str]:
        ids = {s["request_id"] for s in open_steps
               if s.get("rule_id") in rule_ids or (assignee and s.get("assignee_email") == assignee)}
        return sorted(ids)

    # INACTIVE_APPROVER — rule points at an inactive person → approver := backup
    for r in rules:
        if not r.get("active", True) or _active(people.get(r.get("approver_email"))):
            continue
        backup = r.get("backup_email")
        sugg = None
        if backup and _active(people.get(backup)):
            sugg = {"action": "update_rule", "rule_id": r["rule_id"], "changes": {"approver_email": backup, "backup_email": None},
                    "summary": f"Make {_name(backup, people)} the approver of {r['rule_id']} (today's backup)."}
        out.append({"insight_id": f"INACTIVE_APPROVER:{r['rule_id']}", "kind": "INACTIVE_APPROVER", "severity": "high",
                    "stage": r["stage"], "rule_ids": [r["rule_id"]],
                    "title": f"{r['rule_id']} still routes to {_name(r.get('approver_email'), people)} (inactive)",
                    "detail": f"{rule_label(r)} names an approver who is no longer active; every request it matches "
                              f"falls back to {'the backup ' + _name(backup, people) if backup else 'the CoE queue'} "
                              "and is counted as a correction.",
                    "suggestion": sugg, "affected_open_requests": affected({r["rule_id"]})})

    # OUT_OF_OFFICE — approver away today (informational)
    ooo: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for r in rules:
        p = people.get(r.get("approver_email"))
        if r.get("active", True) and _active(p) and out_of_office(p, today):
            ooo[(r.get("approver_email"), r["stage"])].append(r)
    for (email, stage), rs in sorted(ooo.items()):
        p = people.get(email) or {}
        delegate = p.get("delegate_email")
        until = parse_date(p.get("ooo_to"))
        ids = sorted(r["rule_id"] for r in rs)
        out.append({"insight_id": f"OUT_OF_OFFICE:{stage}:{email}", "kind": "OUT_OF_OFFICE", "severity": "low",
                    "stage": stage, "rule_ids": ids,
                    "title": f"{_name(email, people)} is out of office" + (f" until {_date(until)}" if until else ""),
                    "detail": f"{', '.join(ids)} route to {_name(email, people)}; while away the engine assigns "
                              f"{_name(delegate, people) + ' (delegate)' if delegate else 'the rule backup or the CoE queue'}.",
                    "suggestion": None, "affected_open_requests": affected(set(ids), email)})

    # ROUTING_GAP — franchise × region with no rule → create_rule to the most-used approver
    for stage in ref.STAGES:
        rows = [WILD] if stage == "TRADE" else franchises
        for f in rows:
            for reg in regions:
                pr = probe(stage, f, reg)
                if candidates(stage, pr, rules):
                    continue
                pool = [r.get("approver_email") for r in rules if r["stage"] == stage and r.get("active", True)
                        and (f == WILD or r.get("franchise") == f) and _active(people.get(r.get("approver_email")))]
                common = Counter(pool).most_common(1)
                approver = common[0][0] if common else ref.fallback_queue_email()
                new_id = next_rule_id(stage, all_ids)
                rule = {"rule_id": new_id, "stage": stage, "franchise": pr["franchise"],
                        "source_region": pr["source_region"], "dest_region": pr["dest_region"], "min_value_usd": 0,
                        "max_value_usd": None, "approver_email": approver, "backup_email": None, "sla_hours": None,
                        "priority": 100, "active": True,
                        "notes": f"Closes the routing gap {_dim(f)} · {reg} found by the routing insights"}
                where = f"{_dim(pr['franchise'])} · {_dim(pr['source_region'])} → {_dim(pr['dest_region'])}"
                out.append({"insight_id": f"ROUTING_GAP:{stage}:{f}:{reg}", "kind": "ROUTING_GAP", "severity": "high",
                            "stage": stage, "rule_ids": [],
                            "title": f"No {ref.stage_label(stage)} rule for {where}",
                            "detail": f"Requests for {where} land in the CoE routing queue "
                                      f"({_name(ref.fallback_queue_email(), people)}) and wait for a manual pick.",
                            "suggestion": {"action": "create_rule", "rule": rule,
                                           "summary": f"Create {new_id}: {where} → {_name(approver, people)} "
                                                      f"(most-used {ref.stage_label(stage)} approver for {_dim(f)})."},
                            "affected_open_requests": sorted({s["request_id"] for s in open_steps
                                                              if s.get("stage") == stage and not s.get("rule_id")})})

    # AMBIGUOUS_RULES — deactivate the newer / duplicate rule
    for a, b in ambiguous_pairs(rules, people, today, franchises, regions):
        newer = max((a, b), key=lambda r: (_ts(r.get("updated_at")), int(r.get("version") or 1), r["rule_id"]))
        keep = b if newer is a else a
        ids = sorted((a["rule_id"], b["rule_id"]))
        out.append({"insight_id": f"AMBIGUOUS_RULES:{'+'.join(ids)}", "kind": "AMBIGUOUS_RULES", "severity": "medium",
                    "stage": a["stage"], "rule_ids": ids,
                    "title": f"{ids[0]} and {ids[1]} overlap with different approvers",
                    "detail": f"{rule_label(a)} → {_name(a.get('approver_email'), people)} and {rule_label(b)} → "
                              f"{_name(b.get('approver_email'), people)} tie on priority and specificity; the engine "
                              f"picks {min(ids)} by id and flags every match.",
                    "suggestion": {"action": "deactivate_rule", "rule_id": newer["rule_id"], "changes": {"active": False},
                                   "summary": f"Deactivate {newer['rule_id']} (the newer rule) and keep {keep['rule_id']} "
                                              f"→ {_name(keep.get('approver_email'), people)}."},
                    "affected_open_requests": affected({a["rule_id"], b["rule_id"]})})

    # REPEATED_REROUTE — ≥ 2 manual reroutes from the same rule to the same person → approver := that person
    groups: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for e in reroutes:
        if not e.get("auto") and e.get("rule_id") and e.get("to_email"):
            groups[(e["rule_id"], e["to_email"])].append(e)
    for (rule_id, to), evs in sorted(groups.items()):
        r = by_id.get(rule_id)
        if len(evs) < 2 or r is None or r.get("approver_email") == to or not _active(people.get(to)):
            continue
        codes = Counter(e.get("reason_code") for e in evs).most_common(1)[0][0]
        out.append({"insight_id": f"REPEATED_REROUTE:{rule_id}:{to}", "kind": "REPEATED_REROUTE", "severity": "medium",
                    "stage": r["stage"], "rule_ids": [rule_id],
                    "title": f"{rule_id} was manually rerouted to {_name(to, people)} {len(evs)} times",
                    "detail": f"Approvers keep moving {rule_label(r)} work from {_name(r.get('approver_email'), people)} "
                              f"to {_name(to, people)} (mostly {codes}) — each reroute costs a hand-off.",
                    "suggestion": {"action": "update_rule", "rule_id": rule_id, "changes": {"approver_email": to},
                                   "summary": f"Make {_name(to, people)} the approver of {rule_id}."},
                    "affected_open_requests": sorted({e["request_id"] for e in evs if e.get("request_id") in
                                                      {s["request_id"] for s in open_steps}})})
    severity_rank = {"high": 0, "medium": 1, "low": 2}
    out.sort(key=lambda i: (severity_rank[i["severity"]], ref.STAGE_SEQ[i["stage"]], i["insight_id"]))
    return out
