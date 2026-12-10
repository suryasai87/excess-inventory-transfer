"""Who may do what to a transfer request (CONTRACT §4) — shared by the state machine (``workflow``) and by
``RequestDetail.allowed_actions`` so the buttons the UI renders are exactly the actions the server accepts.

* Acting identity = the persona when acting as one; personas never inherit the real user's roles.
* **Coordinator** for workflow actions: a person with ``function = COE``, or — acting as themselves — a real user
  holding the in-app ``coordinator`` or ``admin`` role.
* Approve / reject / request info: the step's assignee or the assignee's delegate; a coordinator may **override**
  (decide on the assignee's behalf) with a required reason, recorded as ``override = true``.
"""
from __future__ import annotations

import datetime as dt
from typing import Any

from backend.core import roles
from backend.core.identity import Actor
from backend.domain import clock
from backend.domain import reference as ref

NUDGE_EVERY_S = 3600


def coordinates(actor: Actor) -> bool:
    if actor.anonymous:
        return False
    if actor.function == "COE":
        return True
    if not actor.is_persona and roles.roles_of(actor.real_email) & {"admin", "coordinator"}:
        return True
    return False


def active_step(steps: list[dict]) -> dict | None:
    for s in steps:
        if s.get("status") in ref.ACTIVE_STEP:
            return s
    return None


def is_requester(actor: Actor, req: dict) -> bool:
    return not actor.anonymous and actor.email == req.get("requester_email")


def is_decider(actor: Actor, step: dict | None, people: dict[str, dict]) -> bool:
    """The assignee, or the assignee's delegate."""
    if step is None or actor.anonymous:
        return False
    assignee = step.get("assignee_email")
    if actor.email == assignee:
        return True
    return bool((people.get(assignee) or {}).get("delegate_email") == actor.email)


def mentioned_in_open_question(actor: Actor, step: dict | None, comments: list[dict]) -> bool:
    if step is None:
        return False
    for c in comments:
        if c.get("kind") == "QUESTION" and c.get("parent_id") is None and not c.get("resolved") \
                and (c.get("stage") in (None, step.get("stage"))) and actor.email in (c.get("mentions") or []):
            return True
    return False


def nudge_rate_limited(step: dict | None, now: dt.datetime | None = None) -> bool:
    if step is None or step.get("nudged_at") is None:
        return False
    now = now or clock.now()
    return (now - clock.as_utc(step["nudged_at"])).total_seconds() < NUDGE_EVERY_S  # type: ignore[operator]


def state_allows(action: str, req: dict, step: dict | None) -> bool:
    status = req.get("status")
    st = (step or {}).get("status")
    return {
        "submit": status == "DRAFT",
        "approve": status == "IN_REVIEW" and st == "PENDING",
        "reject": status == "IN_REVIEW" and st in ("PENDING", "INFO_REQUESTED"),
        "request_info": status == "IN_REVIEW" and st == "PENDING",
        "provide_info": status == "IN_REVIEW" and st == "INFO_REQUESTED",
        "reroute": status == "IN_REVIEW" and st in ("PENDING", "INFO_REQUESTED"),
        "nudge": status == "IN_REVIEW" and st == "PENDING",
        "send_to_sap": status == "READY_FOR_SAP",
        "goods_issue": status == "SAP_POSTED",
        "goods_receipt": status == "IN_TRANSIT",
        "cancel": status in ("DRAFT", "IN_REVIEW", "READY_FOR_SAP"),
        "assign_wave": status not in ref.TERMINAL,
    }.get(action, False)


def permission(action: str, actor: Actor, req: dict, step: dict | None, people: dict[str, dict],
               comments: list[dict] | None = None) -> tuple[bool, bool]:
    """→ (allowed, is_override). Assumes ``state_allows`` already holds."""
    if actor.anonymous:
        return False, False
    coord = coordinates(actor)
    if action in ("submit", "send_to_sap", "cancel", "assign_wave"):
        return is_requester(actor, req) or coord, False
    if action in ("approve", "reject", "request_info"):
        if is_decider(actor, step, people):
            return True, False
        return (True, True) if coord else (False, False)
    if action == "provide_info":
        return (is_requester(actor, req) or coord or mentioned_in_open_question(actor, step, comments or [])), False
    if action == "reroute":
        return (is_decider(actor, step, people) or coord), False
    if action == "nudge":
        return (step is not None and actor.email != step.get("assignee_email")), False
    if action in ("goods_issue", "goods_receipt"):
        return coord, False
    return False, False


def allowed_actions(actor: Actor, req: dict, steps: list[dict], people: dict[str, dict], comments: list[dict],
                    now: dt.datetime | None = None) -> list[str]:
    step = active_step(steps)
    out = []
    for action in ref.ACTIONS:
        if not state_allows(action, req, step):
            continue
        ok, _ = permission(action, actor, req, step, people, comments)
        if not ok:
            continue
        if action == "nudge" and nudge_rate_limited(step, now):
            continue
        out.append(action)
    return out


def summary_of_rights(actor: Actor) -> dict[str, Any]:
    return {"coordinates": coordinates(actor)}
