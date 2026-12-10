"""The approver context brief (``POST /api/requests/{id}/brief``) — read-only, never writes state.

What / why / value, open questions, routing notes and risks (registration, export class, expiry) for the person
who has to decide. An LLM on the serving endpoint ``EIT_LLM_ENDPOINT`` writes it from the request's facts only
(``workspace_client().api_client.do`` POST ``/serving-endpoints/<ep>/invocations``, strict 20 s timeout); when AI is
switched off, the endpoint fails, times out or answers empty, the deterministic rules brief is returned instead
(``source: "rules"``) — the page never waits longer than the timeout and never errors.
"""
from __future__ import annotations

import concurrent.futures
import json
import logging
from typing import Any

from backend.core.config import get_settings, workspace_client
from backend.core.jsonutil import iso_ts
from backend.domain import clock
from backend.domain import reference as ref

log = logging.getLogger("eit.brief")

TIMEOUT_S = 20.0
MAX_TOKENS = 900
_pool = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="eit-brief")

SYSTEM_PROMPT = (
    "You write short context briefs for supply-chain approvers at Halcyon MedTech (a synthetic company). "
    "Use ONLY the facts in the JSON you are given — never invent numbers, people, dates or regulations. "
    "Write GitHub-flavoured markdown with exactly these sections: '### What & why', '### Value', "
    "'### Open questions', '### Routing notes', '### Risks to check'. Keep it under 220 words, use bullet points, "
    "mention money in USD with thousands separators, and end with one line starting '**Suggested focus:**'. "
    "The SAP connector is simulated; say so if you mention SAP."
)


def _money(v: Any) -> str:
    try:
        return f"${float(v):,.0f}"
    except (TypeError, ValueError):
        return "—"


def facts(detail: dict[str, Any]) -> dict[str, Any]:
    """The compact, model-safe fact sheet both briefs are written from."""
    act = next((s for s in detail.get("steps") or [] if s.get("status") in ("PENDING", "INFO_REQUESTED")), None)
    open_qs = [t["root"]["body"] for t in detail.get("threads") or []
               if t["root"]["kind"] == "QUESTION" and not t["root"]["resolved"]]
    return {
        "request_id": detail["request_id"], "opportunity_id": detail.get("opportunity_id"), "title": detail["title"],
        "status": detail["status"],
        "current_stage": detail.get("current_stage"), "priority": detail["priority"],
        "product": {"sku": detail["sku"], "name": detail["product_name"], "franchise": detail["franchise"],
                    "family": detail.get("product_family")},
        "lane": {"from": f"{detail['source_location']} ({detail['source_region']})",
                 "to": f"{detail['dest_location']} ({detail['dest_region']})"},
        "quantity": detail["quantity"], "value_usd": detail["value_usd"],
        "freight_usd": detail.get("freight_est_usd"), "duty_usd": detail.get("duty_est_usd"),
        "write_off_avoided_usd": detail.get("write_off_avoided_usd"), "net_benefit_usd": detail.get("net_benefit_usd"),
        "months_to_expiry": detail.get("months_to_expiry"), "registered_in_destination": detail.get("registered_in_dest"),
        "export_control": detail.get("export_control"), "need_by_date": detail.get("need_by_date"),
        "justification": (detail.get("justification") or "")[:800],
        "approvals": [{"stage": s["stage"], "status": s["status"], "assignee": s["assignee"]["display_name"],
                       "assigned_via": s["assigned_via"], "rule_id": s.get("rule_id"),
                       "warnings": s.get("routing_warnings"), "sla_state": s.get("sla_state")}
                      for s in detail.get("steps") or []],
        "current_approver": act["assignee"]["display_name"] if act else None,
        "open_questions": open_qs[:5],
        "reroutes": [{"stage": e["stage"], "from": e["from"]["display_name"], "to": e["to"]["display_name"],
                      "reason": e["reason_code"], "auto": e["auto"]} for e in detail.get("reroutes") or []],
        "opportunity_rationale": (detail.get("opportunity") or {}).get("rationale"),
    }


def rules_brief(detail: dict[str, Any]) -> str:
    f = facts(detail)
    lines = [f"### What & why",
             f"- Move **{f['quantity']:,} × {f['product']['name']}** ({f['product']['sku']}, {f['product']['franchise']}) "
             f"from {f['lane']['from']} to {f['lane']['to']}.",
             f"- {f['justification'] or 'No justification given.'}"]
    if f["opportunity_rationale"]:
        lines.append(f"- Opportunity: {f['opportunity_rationale']}")
    lines += ["", "### Value",
              f"- Goods value {_money(f['value_usd'])}; write-off avoided {_money(f['write_off_avoided_usd'])}.",
              f"- Freight {_money(f['freight_usd'])} + duty {_money(f['duty_usd'])} → net benefit "
              f"**{_money(f['net_benefit_usd'])}**."]
    lines += ["", "### Open questions"]
    lines += [f"- {q[:240]}" for q in f["open_questions"]] or ["- None open."]
    lines += ["", "### Routing notes"]
    for s in f["approvals"]:
        bits = [f"{ref.stage_label(s['stage'])}: {s['assignee']} ({s['status'].lower().replace('_', ' ')}"
                f"{', via ' + s['assigned_via'].replace('_', ' ') if s['assigned_via'] != 'rule' else ''})"]
        if s.get("rule_id"):
            bits.append(f"rule {s['rule_id']}")
        if s.get("warnings"):
            bits.append("⚠ " + ", ".join(w.replace("_", " ").lower() for w in s["warnings"]))
        lines.append("- " + " · ".join(bits))
    for e in f["reroutes"]:
        lines.append(f"- {'Auto-corrected' if e['auto'] else 'Rerouted'} at {ref.stage_label(e['stage'])}: "
                     f"{e['from']} → {e['to']} ({e['reason'].replace('_', ' ').lower()})")
    risks = []
    if f["registered_in_destination"] is False:
        risks.append("SKU is **not registered** in the destination country — Trade will block it.")
    if f["export_control"] and f["export_control"] != "EAR99":
        risks.append(f"Export class **{f['export_control']}** — needs a trade-controls check (end-user statement).")
    if f["months_to_expiry"] is not None and f["months_to_expiry"] < 9:
        risks.append(f"Earliest batch expires in **{f['months_to_expiry']:.1f} months** — every day of delay erodes the "
                     "write-off avoided.")
    net = f["net_benefit_usd"] or 0
    if f["value_usd"] and net < 0.1 * float(f["value_usd"]):
        risks.append("Net benefit is under 10 % of the goods value — freight and duty eat most of it.")
    if f["need_by_date"]:
        risks.append(f"Destination needs the stock by {f['need_by_date']}.")
    lines += ["", "### Risks to check"] + ([f"- {r}" for r in risks] or ["- No registration, export or expiry flags."])
    focus = ("answer the open question first" if f["open_questions"] else
             "confirm registration before anything else" if f["registered_in_destination"] is False else
             "the export-control paperwork" if f["export_control"] and f["export_control"] != "EAR99" else
             "the landed cost versus the write-off avoided")
    lines += ["", f"**Suggested focus:** {focus}."]
    return "\n".join(lines)


def _content(res: Any) -> str:
    if not isinstance(res, dict):
        return ""
    choices = res.get("choices") or []
    if not choices:
        return ""
    msg = (choices[0] or {}).get("message") or {}
    content = msg.get("content")
    if isinstance(content, list):
        return "".join(str(p.get("text", "")) for p in content if isinstance(p, dict))
    return str(content or "")


def _call_llm(endpoint: str, fact_sheet: dict[str, Any]) -> str:
    body = {"messages": [{"role": "system", "content": SYSTEM_PROMPT},
                         {"role": "user", "content": "Facts (JSON):\n" + json.dumps(fact_sheet, default=str)}],
            "max_tokens": MAX_TOKENS}
    res = workspace_client().api_client.do("POST", f"/serving-endpoints/{endpoint}/invocations", body=body)
    return _content(res).strip()


def brief(detail: dict[str, Any]) -> dict[str, Any]:
    s = get_settings()
    generated = iso_ts(clock.now())
    if s.ai_enabled and s.llm_endpoint:
        try:
            fut = _pool.submit(_call_llm, s.llm_endpoint, facts(detail))
            text = fut.result(timeout=TIMEOUT_S)
            if text:
                return {"markdown": text, "source": "llm", "model": s.llm_endpoint, "generated_at": generated}
            log.info("brief: empty LLM answer — rules brief")
        except concurrent.futures.TimeoutError:
            log.info("brief: LLM timed out after %ss — rules brief", TIMEOUT_S)
        except Exception as exc:  # noqa: BLE001 — the rules brief always answers
            log.info("brief: LLM unavailable (%s) — rules brief", type(exc).__name__)
    return {"markdown": rules_brief(detail), "source": "rules", "model": None, "generated_at": generated}
