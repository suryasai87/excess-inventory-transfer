"""Reference data: ``model/workflow_seed.yml`` (stages, people, routing rules, waves) and the fixed vocabularies of
the workflow (statuses, board columns, priorities, reroute reasons). Locations and franchises come from the gold
tables through the tiered reader (``reference_view``)."""
from __future__ import annotations

import functools
from typing import Any

import yaml

from backend.core.config import MODEL_DIR

STAGES: tuple[str, ...] = ("FINANCE", "TRADE", "IBP")
STAGE_SEQ = {s: i + 1 for i, s in enumerate(STAGES)}
FUNCTIONS = ("DEMAND", "COE", "FINANCE", "TRADE", "IBP")
STATUSES = ("DRAFT", "IN_REVIEW", "READY_FOR_SAP", "SAP_POSTED", "IN_TRANSIT", "RECEIVED", "REJECTED", "CANCELLED")
OPEN_STATUSES = ("DRAFT", "IN_REVIEW", "READY_FOR_SAP", "SAP_POSTED", "IN_TRANSIT")
LIVE_EXCLUDED = ("REJECTED", "CANCELLED")          # a request in any other status is "live" for its opportunity
TERMINAL = ("RECEIVED", "REJECTED", "CANCELLED")
STEP_STATUSES = ("WAITING", "PENDING", "INFO_REQUESTED", "APPROVED", "REJECTED", "SKIPPED")
ACTIVE_STEP = ("PENDING", "INFO_REQUESTED")
PRIORITIES = ("LOW", "MEDIUM", "HIGH", "CRITICAL")
PRIORITY_RANK = {p: i for i, p in enumerate(PRIORITIES)}
REROUTE_REASONS = ("WRONG_FRANCHISE_OWNER", "WRONG_REGION", "VALUE_THRESHOLD", "OUT_OF_OFFICE",
                   "APPROVER_CHANGED_ROLE", "OTHER")
ASSIGNED_VIA = ("rule", "delegate_ooo", "backup_inactive", "fallback_queue", "reroute", "override")
COMMENT_KINDS = ("COMMENT", "QUESTION", "ANSWER", "DECISION", "SYSTEM")
NOTIFICATION_KINDS = ("ASSIGNED", "MENTION", "INFO_REQUESTED", "INFO_PROVIDED", "APPROVED", "REJECTED", "REROUTED",
                      "SLA_BREACH", "NUDGE", "SAP_POSTED", "RECEIVED", "COMMENT")
WAVE_STATUSES = ("PLANNED", "ACTIVE", "CLOSED")
ACTIONS = ("submit", "approve", "reject", "request_info", "provide_info", "reroute", "nudge", "send_to_sap",
           "goods_issue", "goods_receipt", "cancel", "assign_wave")
REGION_ORDER = ("NA", "EMEA", "APAC", "LATAM")

COLUMNS: tuple[tuple[str, str, str | None], ...] = (
    ("DRAFT", "Draft", None),
    ("FINANCE", "Finance", "FINANCE"),
    ("TRADE", "Trade compliance", "TRADE"),
    ("IBP", "IBP", "IBP"),
    ("READY_FOR_SAP", "Ready for SAP", None),
    ("EXECUTION", "In execution (SAP simulated)", None),
    ("DONE", "Received", None),
    ("CLOSED", "Closed", None),
)
COLUMN_LABEL = {c: label for c, label, _ in COLUMNS}


def column_of(status: str, current_stage: str | None) -> str:
    """Board column of a request (CONTRACT §4)."""
    if status == "DRAFT":
        return "DRAFT"
    if status == "IN_REVIEW":
        return current_stage or "FINANCE"
    if status == "READY_FOR_SAP":
        return "READY_FOR_SAP"
    if status in ("SAP_POSTED", "IN_TRANSIT"):
        return "EXECUTION"
    if status == "RECEIVED":
        return "DONE"
    return "CLOSED"


@functools.lru_cache(maxsize=1)
def seed_doc() -> dict[str, Any]:
    with open(MODEL_DIR / "workflow_seed.yml", encoding="utf-8") as fh:
        return yaml.safe_load(fh) or {}


def company() -> str:
    return str(seed_doc().get("company") or "Halcyon MedTech (synthetic)")


def email_domain() -> str:
    return str(seed_doc().get("email_domain") or "halcyon-medtech.example")


def qualify(handle: str | None) -> str | None:
    """``sofia.marchetti`` → ``sofia.marchetti@<email_domain>`` (full emails pass through, lower-cased)."""
    if not handle:
        return None
    h = str(handle).strip().lower()
    return h if "@" in h else f"{h}@{email_domain()}"


def fallback_queue_email() -> str:
    return qualify(seed_doc().get("fallback_queue_email")) or qualify("sam.okafor")  # type: ignore[return-value]


@functools.lru_cache(maxsize=1)
def stages() -> list[dict[str, Any]]:
    out = []
    for s in seed_doc().get("stages") or []:
        out.append({"stage": s["stage"], "seq": int(s["seq"]), "label": s["label"],
                    "default_sla_hours": int(s["default_sla_hours"]), "checks": s.get("checks", "")})
    return sorted(out, key=lambda x: x["seq"])


def stage_defaults() -> dict[str, int]:
    return {s["stage"]: s["default_sla_hours"] for s in stages()}


def stage_label(stage: str | None) -> str:
    for s in stages():
        if s["stage"] == stage:
            return s["label"]
    return stage or ""


def franchise_order() -> list[str]:
    """Franchises in the order the routing rules introduce them (stable UI order)."""
    seen: list[str] = []
    for r in seed_doc().get("routing_rules") or []:
        f = r.get("franchise")
        if f and f != "*" and f not in seen:
            seen.append(f)
    for p in seed_doc().get("people") or []:
        f = p.get("franchise")
        if f and f not in seen:
            seen.append(f)
    return seen


def avatar_hue(email: str) -> int:
    h = 0
    for ch in email:
        h = (h * 31 + ord(ch)) % 360
    return h
