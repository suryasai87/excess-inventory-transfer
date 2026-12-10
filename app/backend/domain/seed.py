"""The demo seed (CONTRACT §8) — first start on an empty app schema, Admin › Reset demo, and the in-memory
read-only synthetic workflow view all come from ``build(now)``.

``build`` is pure and deterministic for a given ``now``: people, rules and waves from ``model/workflow_seed.yml``;
38 requests (36 from the shipped snapshot opportunities + 2 manual ones) placed on the board as
DRAFT 4 · FINANCE 7 · TRADE 6 · IBP 5 · READY_FOR_SAP 4 · EXECUTION 4 · DONE 5 · CLOSED 3, every approval routed
by the real routing engine, with the planted traps:

* Orthopaedics shipped from EMEA → Lukas Brenner is out of office → delegate Sofia Marchetti (``delegate_ooo``)
* Cardiovascular shipped from EMEA → RR-FIN-010 names inactive Henrik Olsen → backup Priya Raman
* manual Vision BR-CPS → US-IND → no LATAM Vision Finance rule → CoE queue Sam Okafor (``ROUTING_GAP``)
* Surgery → EMEA at IBP → RR-IBP-005 / RR-IBP-006 tie (``AMBIGUOUS_RULES``)
* ≥ $400k at Finance → VP Finance Elena Kovacs (RR-FIN-020, priority 10)
* one Finance step breached, one at warning, one Trade step INFO_REQUESTED with an open QUESTION thread
* OPP-0034 (not registered in Japan) rejected at Trade with a DECISION comment
* 4 manual reroutes, two of them RR-TRD-010 → Annelies de Vries (→ a REPEATED_REROUTE insight)

Timestamps are relative to ``now``; waves are two-week sprints (Monday start): one closed, the active one, two
planned. ``activity_event`` and notifications are back-filled so the feed, inbox and burndown look real.

``apply(conn, data)`` inserts a build into Lakebase (ids from the tables' own sequences so the live-feed cursor keeps
increasing across resets; rule versions continue the append-only history).
"""
from __future__ import annotations

import datetime as dt
import logging
import threading
from typing import Any

from psycopg import sql
from psycopg.types.json import Jsonb

from backend.core import audit, lakebase, reader, roles
from backend.core.config import get_settings
from backend.core.errors import Forbidden, StoreUnavailable, ValidationFailed
from backend.core.jsonutil import clean
from backend.domain import clock, feed, routing
from backend.domain import reference as ref
from backend.domain.comments import parse_mentions
from backend.domain.people import seed_people

log = logging.getLogger("eit.seed")

TABLE_ORDER = ("person", "routing_rule", "routing_rule_version", "transfer_wave", "transfer_request",
               "approval_step", "reroute_event", "comment", "sap_movement_order", "activity_event", "notification")
SYSTEM_ACTOR = "system"
FIRST_REQUEST_NO = 10001
FIRST_STO_NO = 10001
# seed history: days since each rule was last edited (RR-IBP-005 was added during the EMEA reorg — the newer of
# the ambiguous pair; RR-FIN-020 is the delegation-of-authority rule from the last policy refresh)
RULE_AGE_DAYS = {"RR-IBP-005": 75, "RR-FIN-020": 160}
DEFAULT_RULE_AGE_DAYS = 420


def H(hours: float) -> dt.timedelta:
    return dt.timedelta(hours=hours)


def q(handle: str | None) -> str | None:
    return ref.qualify(handle)


# ---------------------------------------------------------------------------------------------- reference

def seed_rules(now: dt.datetime) -> list[dict[str, Any]]:
    out = []
    for r in ref.seed_doc().get("routing_rules") or []:
        mx = r.get("max_value_usd")
        out.append({"rule_id": r["rule_id"], "stage": r["stage"], "franchise": r.get("franchise", "*") or "*",
                    "source_region": r.get("source_region", "*") or "*", "dest_region": r.get("dest_region", "*") or "*",
                    "min_value_usd": float(r.get("min_value_usd") or 0), "max_value_usd": float(mx) if mx is not None else None,
                    "approver_email": q(r["approver"]), "backup_email": q(r.get("backup")),
                    "sla_hours": int(r["sla_hours"]) if r.get("sla_hours") else None,
                    "priority": int(r.get("priority", 100)), "active": bool(r.get("active", True)),
                    "notes": r.get("notes") or "", "version": 1, "updated_by": ref.fallback_queue_email(),
                    "updated_at": now - dt.timedelta(days=RULE_AGE_DAYS.get(r["rule_id"], DEFAULT_RULE_AGE_DAYS))})
    return out


def rule_snapshot(r: dict[str, Any]) -> dict[str, Any]:
    keys = ("rule_id", "stage", "franchise", "source_region", "dest_region", "min_value_usd", "max_value_usd",
            "approver_email", "backup_email", "sla_hours", "priority", "active", "notes", "version")
    return clean({k: r.get(k) for k in keys})


def _wave_name(start: dt.date, end: dt.date) -> str:
    return f"Wave {start.isocalendar()[1]} · {start.day} {start:%b} – {end.day} {end:%b}"


def wave_id_for(start: dt.date) -> str:
    y, w, _ = start.isocalendar()
    return f"WAVE-{y}-{w:02d}"


def seed_waves(today: dt.date, now: dt.datetime) -> dict[str, dict[str, Any]]:
    cfg = ref.seed_doc().get("waves") or {}
    length = int(cfg.get("length_days", 14))
    goals = cfg.get("goals") or {}
    monday = today - dt.timedelta(days=today.weekday())
    active_start = monday - dt.timedelta(days=7)
    starts = {"closed": active_start - dt.timedelta(days=length), "active": active_start,
              "planned_1": active_start + dt.timedelta(days=length),
              "planned_2": active_start + dt.timedelta(days=2 * length)}
    status = {"closed": "CLOSED", "active": "ACTIVE", "planned_1": "PLANNED", "planned_2": "PLANNED"}
    out = {}
    for key, start in starts.items():
        end = start + dt.timedelta(days=length - 1)
        created = dt.datetime.combine(start - dt.timedelta(days=10), dt.time(9, 0), clock.UTC)
        out[key] = {"wave_id": wave_id_for(start), "name": _wave_name(start, end), "start_date": start, "end_date": end,
                    "status": status[key], "goal": goals.get(key, ""),
                    "capacity_value_usd": float(cfg.get("capacity_value_usd", 2_500_000)),
                    "capacity_requests": int(cfg.get("capacity_requests", 12)),
                    "created_by": ref.fallback_queue_email(), "created_at": min(created, now),
                    "updated_at": min(dt.datetime.combine(start, dt.time(8, 0), clock.UTC), now)}
    return out


def request_tags(months_to_expiry: float | None, export_control: str | None, registered: bool, manual: bool) -> list[str]:
    tags = []
    if months_to_expiry is not None and months_to_expiry < 9:
        tags.append("expiry-risk")
    if export_control and export_control != "EAR99":
        tags.append("export-controlled")
    if not registered:
        tags.append("not-registered")
    if manual:
        tags.append("manual")
    return tags


# ---------------------------------------------------------------------------------------------- the 38 requests
# col: board column. sub_h: hours ago submitted (or anchor for history that must fall inside a wave).
# d: hours spent in each completed stage. reroute: {stage: (to, reason_code, text, hours after activation)}.
# Comments: at = hours ago, or (milestone, hours after it); reply = index of the parent within the request.
E, NUDGE = "ethan.brooks", "nudge"

SPECS: list[dict[str, Any]] = [
    # ------------------------------------------------------------------ FINANCE (7)
    {"opp": "OPP-0001", "col": "FINANCE", "requester": E, "priority": "HIGH", "wave": "active", "sub_h": 20,
     "comments": [
         {"by": E, "at": 19, "stage": "FINANCE",
          "body": "@elena.kovacs this one is above the $400k delegation-of-authority line, so it routed straight to you. "
                  "157 flow-diverter delivery microcatheters at Memphis expire in 5 months; Milton Keynes is down to "
                  "7 days of supply."},
         {"by": "elena.kovacs", "at": 8, "reply": 0,
          "body": "Thanks Ethan. Before I sign: is the transfer price at standard cost, or at the EMEA list price we used "
                  "for the Q3 moves?"},
         {"by": E, "at": 6, "reply": 0,
          "body": "Standard cost — $5,294.20 a unit, $831k in total. Landed cost is in the justification: about $34k "
                  "freight and duty against $665k of write-off avoided."}]},
    {"opp": "OPP-0012", "col": "FINANCE", "requester": "chloe.martin", "priority": "MEDIUM", "wave": None, "sub_h": 26,
     "comments": [
         {"by": "sofia.marchetti", "at": 20, "stage": "FINANCE",
          "body": "Covering for Lukas while he is out. @chloe.martin is the Venlo stock already QA-released, or still in "
                  "quarantine after the cycle count?", "resolved": ("sofia.marchetti", 16)},
         {"by": "chloe.martin", "at": 17, "reply": 0,
          "body": "Released on Friday — the batch certificates are on the stock record. Indianapolis needs it before "
                  "the knee-system launch."}]},
    {"manual": {"sku": "VIS-PC-1079", "source": "BR-CPS", "dest": "US-IND", "qty": 200,
                "justification": "Campinas holds four months of viscoelastic syringes after a tender slipped; Indianapolis "
                                 "is short for the Q1 cataract-season build. Not in the opportunity list because the "
                                 "lane is new — raised manually."},
     "col": "FINANCE", "requester": "valentina.rossi", "priority": "MEDIUM", "wave": None, "sub_h": 30,
     "comments": [
         {"by": "sam.okafor", "at": 28, "stage": "FINANCE",
          "body": "Landed in the CoE routing queue: there is no Finance rule for Vision shipped out of LATAM. "
                  "@aisha.bello could you take this one while we add the rule?"},
         {"by": "aisha.bello", "at": 24, "reply": 0,
          "body": "Yes — I own the Vision P&L globally. Reroute it to me and I will approve it the same day; please add "
                  "the missing rule so the next Campinas move skips the queue."}]},
    {"opp": "OPP-0006", "col": "FINANCE", "requester": "chloe.martin", "priority": "MEDIUM", "wave": "planned_1", "sub_h": 12,
     "comments": [
         {"by": "priya.raman", "at": 10, "stage": "FINANCE",
          "body": "Henrik moved to Treasury in Q3 and RR-FIN-010 still names him, so this came to me as the backup. "
                  "Reviewing it today."},
         {"by": "julia.novak", "at": 9, "reply": 0,
          "body": "Thanks Priya — the routing insights page flags RR-FIN-010 too. We will repoint it once the wave closes."}]},
    {"opp": "OPP-0003", "col": "FINANCE", "requester": E, "priority": "HIGH", "wave": "active", "sub_h": 58, "nudge_h": 6,
     "comments": [
         {"by": E, "at": 7, "stage": "FINANCE",
          "body": "@dana.whitfield gentle nudge — $210k of knee components, and Venlo runs dry before the December freeze "
                  "if this misses Thursday's truck."}]},
    {"opp": "OPP-0005", "col": "FINANCE", "requester": "arjun.mehta", "priority": "MEDIUM", "wave": None, "sub_h": 38},
    {"opp": "OPP-0010", "col": "FINANCE", "requester": E, "priority": "MEDIUM", "wave": "active", "sub_h": 5},
    # ------------------------------------------------------------------ TRADE (6)
    {"opp": "OPP-0002", "col": "TRADE", "requester": E, "priority": "CRITICAL", "wave": "active", "sub_h": 38, "d": (22,),
     "notes": {"FINANCE": "Approved at VP level — $466k net benefit, standard-cost transfer price confirmed."},
     "info": {"after_h": 10, "by": "rachel.stein",
              "body": "This mapping catheter is classified 5A992. Before I clear it I need the end-user statement from "
                      "Milton Keynes and confirmation that the stock will not be re-exported outside the UK. "
                      "@ethan.brooks can you provide both?"},
     "comments": [
         {"by": "julia.novak", "at": 5, "reply": "info",
          "body": "@ethan.brooks the template is on the CoE trade-compliance page — Milton Keynes signed one in October "
                  "for a different SKU, so it should be quick."}]},
    {"opp": "OPP-0030", "col": "TRADE", "requester": E, "priority": "MEDIUM", "wave": "active", "sub_h": 38, "d": (18,),
     "reroute": {"TRADE": ("annelies.devries", "WRONG_REGION",
                           "EAR99 item — no export licence review needed; EMEA import compliance owns UK receipts.", 4)},
     "comments": [
         {"by": "annelies.devries", "at": 12, "stage": "TRADE",
          "body": "Picked up. HS 901839 matches the UK tariff schedule; checking incoterms with the Milton Keynes "
                  "receiving team."}]},
    {"opp": "OPP-0013", "col": "TRADE", "requester": E, "priority": "MEDIUM", "wave": "active", "sub_h": 38, "d": (30,),
     "comments": [
         {"by": "chloe.martin", "at": 7, "stage": "TRADE",
          "body": "@annelies.devries Frankfurt receiving needs the incoterms on the STO — DAP Frankfurt, please.",
          "resolved": ("chloe.martin", 4)},
         {"by": "annelies.devries", "at": 5, "reply": 0,
          "body": "Noted — DAP Frankfurt. I will clear it once the registration check finishes."}]},
    {"opp": "OPP-0011", "col": "TRADE", "requester": E, "priority": "MEDIUM", "wave": "planned_1", "sub_h": 56, "d": (26,)},
    {"opp": "OPP-0017", "col": "TRADE", "requester": E, "priority": "LOW", "wave": "planned_1", "sub_h": 40, "d": (12,)},
    {"opp": "OPP-0026", "col": "TRADE", "requester": "arjun.mehta", "priority": "MEDIUM", "wave": "planned_1", "sub_h": 23,
     "d": (20,)},
    # ------------------------------------------------------------------ IBP (5)
    {"opp": "OPP-0025", "col": "IBP", "requester": E, "priority": "MEDIUM", "wave": "active", "sub_h": 46, "d": (16, 20),
     "comments": [
         {"by": "ingrid.solberg", "at": 9, "stage": "IBP",
          "body": "This came to me, but Surgery EMEA allocation is usually Nina's — RR-IBP-005 and RR-IBP-006 overlap. "
                  "@nina.patel do you want it?"},
         {"by": "nina.patel", "at": 8, "reply": 0,
          "body": "Keep it this time — the Venlo inbound plan already includes it. Let's retire one of the two rules "
                  "after the wave."},
         {"by": "ingrid.solberg", "at": 7, "reply": 0, "body": "OK, approving after tomorrow's S&OP call."}]},
    {"opp": "OPP-0009", "col": "IBP", "requester": E, "priority": "HIGH", "wave": "active", "sub_h": 50, "d": (30, 14)},
    {"opp": "OPP-0008", "col": "IBP", "requester": E, "priority": "MEDIUM", "wave": "active", "sub_h": 57, "d": (20, 22)},
    {"opp": "OPP-0015", "col": "IBP", "requester": E, "priority": "LOW", "wave": "active", "sub_h": 21, "d": (10, 9)},
    {"opp": "OPP-0033", "col": "IBP", "requester": E, "priority": "LOW", "wave": "planned_1", "sub_h": 51, "d": (24, 18),
     "reroute": {"IBP": ("grace.liu", "WRONG_REGION", "APAC allocation sits with International IBP.", 3)}},
    # ------------------------------------------------------------------ READY_FOR_SAP (4)
    {"opp": "OPP-0004", "col": "READY_FOR_SAP", "requester": E, "priority": "HIGH", "wave": "active", "sub_h": 50,
     "d": (14, 18, 6)},
    {"opp": "OPP-0007", "col": "READY_FOR_SAP", "requester": E, "priority": "HIGH", "wave": "active", "sub_h": 70,
     "d": (20, 24, 10)},
    {"opp": "OPP-0019", "col": "READY_FOR_SAP", "requester": E, "priority": "MEDIUM", "wave": "active", "sub_h": 66,
     "d": (18, 30, 12),
     "comments": [
         {"by": "julia.novak", "at": 5,
          "body": "All three approvals in under three days. @ethan.brooks send it to SAP once the Venlo dock slot is "
                  "confirmed.", "resolved": ("ethan.brooks", 3)},
         {"by": E, "at": 3, "reply": 0, "body": "Dock slot confirmed for Thursday — sending today."}]},
    {"opp": "OPP-0029", "col": "READY_FOR_SAP", "requester": E, "priority": "MEDIUM", "wave": "active", "sub_h": 52,
     "d": (24, 16, 8)},
    # ------------------------------------------------------------------ EXECUTION (4: 2 SAP_POSTED, 2 IN_TRANSIT)
    {"opp": "OPP-0050", "col": "EXECUTION", "exec": "posted", "requester": E, "priority": "MEDIUM", "wave": "active",
     "sub_h": 84, "d": (20, 26, 8), "sap_after_h": 10,
     "reroute": {"TRADE": ("annelies.devries", "WRONG_REGION",
                           "EAR99 — no licence review; UK import compliance sits with EMEA Trade.", 5)},
     "comments": [{"by": "annelies.devries", "at": ("dec:TRADE", 0), "stage": "TRADE",
                   "body": "Cleared — EAR99 and registered in the UK. HS 901839, DAP Milton Keynes."}]},
    {"opp": "OPP-0024", "col": "EXECUTION", "exec": "posted", "requester": E, "priority": "MEDIUM", "wave": "active",
     "sub_h": 80, "d": (16, 20, 10), "sap_after_h": 4},
    {"opp": "OPP-0021", "col": "EXECUTION", "exec": "transit", "requester": E, "priority": "MEDIUM", "wave": "active",
     "sub_h": 154, "d": (22, 26, 9), "sap_after_h": 5, "gi_after_h": 20},
    {"opp": "OPP-0022", "col": "EXECUTION", "exec": "transit", "requester": E, "priority": "MEDIUM", "wave": "active",
     "sub_h": 196, "d": (12, 30, 10), "sap_after_h": 6, "gi_after_h": 18,
     "comments": [{"by": "julia.novak", "at": ("gi", 2),
                   "body": "Goods issued from Toronto; the carrier ETA for Frankfurt is 12 days."}]},
    # ------------------------------------------------------------------ DONE (5) — cycle 1.5–4 days
    {"opp": "OPP-0014", "col": "DONE", "requester": "arjun.mehta", "priority": "MEDIUM", "wave": "closed",
     "anchor": ("received", "closed", 0.65), "d": (30, 20, 12), "sap_after_h": 6, "gi_after_h": 20, "transit_d": 16,
     "reroute": {"FINANCE": ("dana.whitfield", "WRONG_FRANCHISE_OWNER",
                             "Stock is booked to the US Orthopaedics P&L — Dana owns the margin.", 6)}},
    {"opp": "OPP-0016", "col": "DONE", "requester": E, "priority": "MEDIUM", "wave": "closed",
     "anchor": ("received", "closed", 0.8), "d": (18, 22, 8), "sap_after_h": 5, "gi_after_h": 18, "transit_d": 16},
    {"opp": "OPP-0027", "col": "DONE", "requester": E, "priority": "LOW", "wave": "closed",
     "anchor": ("received", "closed", 0.45), "d": (26, 34, 14), "sap_after_h": 6, "gi_after_h": 22, "transit_d": 13},
    {"opp": "OPP-0040", "col": "DONE", "requester": E, "priority": "MEDIUM", "wave": "active",
     "anchor": ("received", "active", 0.45), "d": (16, 14, 8), "sap_after_h": 4, "gi_after_h": 16, "transit_d": 13},
    {"opp": "OPP-0044", "col": "DONE", "requester": E, "priority": "MEDIUM", "wave": "active",
     "anchor": ("received", "active", 0.8), "d": (30, 40, 20), "sap_after_h": 6, "gi_after_h": 20, "transit_d": 11,
     "comments": [{"by": E, "at": ("gr", 2),
                   "body": "Received and put away in Frankfurt — closing the loop. 3.75 days from submission to the "
                           "last approval on this one."}]},
    # ------------------------------------------------------------------ CLOSED (3: 2 REJECTED, 1 CANCELLED)
    {"opp": "OPP-0034", "col": "CLOSED", "requester": E, "priority": "HIGH", "wave": "closed",
     "anchor": ("rejected", "closed", 0.85), "d": (20,),
     "reject": {"after_h": 14, "reason": "Not registered in Japan (PMDA) — Osaka cannot import this SKU.",
                "comment": "Rejected — this flow diverter is not registered in Japan, so Osaka cannot import it. "
                           "Suggest moving the stock to the Singapore hub instead."},
     "comments": [{"by": E, "at": ("rejected", 4), "reply": "decision",
                   "body": "Understood — raising a new request for Singapore."}]},
    {"opp": "OPP-0018", "col": "CLOSED", "requester": "chloe.martin", "priority": "LOW", "wave": None, "sub_h": 166,
     "reject": {"after_h": 22, "reason": "Freight and Brazilian import duty consume almost all of the benefit.",
                "comment": "Rejected — freight and Brazilian import duty consume almost all of the benefit ($7.8k net on "
                           "$117k). Not worth the working capital."}},
    {"opp": "OPP-0031", "col": "CLOSED", "requester": E, "priority": "LOW", "wave": None, "sub_h": 78,
     "cancel": {"after_h": 30, "reason": "Osaka's shortfall is covered by a local allocation from the Singapore hub."}},
    # ------------------------------------------------------------------ DRAFT (4)
    {"opp": "OPP-0020", "col": "DRAFT", "requester": E, "priority": "HIGH", "wave": None, "created_h": 5},
    {"opp": "OPP-0037", "col": "DRAFT", "requester": E, "priority": "LOW", "wave": None, "created_h": 26},
    {"opp": "OPP-0041", "col": "DRAFT", "requester": E, "priority": "MEDIUM", "wave": None, "created_h": 50},
    {"manual": {"sku": "SUR-EN-1077", "source": "BR-CPS", "dest": "US-IND", "qty": 120,
                "justification": "Campinas is overstocked on vessel sealers after the hospital-group contract moved; "
                                 "Indianapolis can absorb them in the Q1 surgical build."},
     "col": "DRAFT", "requester": "valentina.rossi", "priority": "MEDIUM", "wave": None, "created_h": 3},
]

EXPECTED_COLUMNS = {"DRAFT": 4, "FINANCE": 7, "TRADE": 6, "IBP": 5, "READY_FOR_SAP": 4, "EXECUTION": 4, "DONE": 5,
                    "CLOSED": 3}


# ---------------------------------------------------------------------------------------------- builder

class _Builder:
    def __init__(self, now: dt.datetime) -> None:
        self.now = clock.as_utc(now).replace(microsecond=0)  # type: ignore[union-attr]
        self.today = self.now.date()
        self.people_rows = seed_people(self.today)
        self.people = {p["email"]: p for p in self.people_rows}
        for p in self.people_rows:
            p["created_at"] = self.now - dt.timedelta(days=400)
            p["updated_at"] = self.now - dt.timedelta(days=30)
        self.rules = seed_rules(self.now)
        self.waves = seed_waves(self.today, self.now)
        with reader.tier_override("synthetic"):
            self.opps = {r["opportunity_id"]: r for r in reader.snapshot_rows("gold_transfer_opportunity")}
        self.t: dict[str, list[dict]] = {k: [] for k in TABLE_ORDER}
        self.events: list[dict] = []
        self.notes: list[dict] = []
        self.comments: list[dict] = []
        self.steps: list[dict] = []
        self.reroutes: list[dict] = []
        self.coe = ref.fallback_queue_email()

    # ---- helpers
    def name(self, email: str | None) -> str:
        return (self.people.get(email or "") or {}).get("display_name") or (email or "").split("@")[0]

    def wave_window(self, key: str) -> tuple[dt.datetime, dt.datetime]:
        w = self.waves[key]
        start = dt.datetime.combine(w["start_date"], dt.time(0, 0), clock.UTC)
        end = dt.datetime.combine(w["end_date"], dt.time(23, 0), clock.UTC)
        return start, min(end, self.now - H(1))

    def event(self, at: dt.datetime, rid: str | None, actor: str, kind: str, payload: dict | None = None,
              stage: str | None = None, extra: str = "") -> None:
        name = "Workflow engine" if actor == SYSTEM_ACTOR else self.name(actor)
        self.events.append({"occurred_at": at, "request_id": rid, "actor_email": actor, "real_user": None, "kind": kind,
                            "summary": feed.summary(kind, name, rid, stage=stage, extra=extra), "payload": payload})

    def notify(self, at: dt.datetime, rid: str, recipients: list[str | None], kind: str, title: str, body: str = "",
               actor: str | None = None) -> None:
        seen = set()
        for r in recipients:
            if not r or r in seen or r == actor:
                continue
            seen.add(r)
            age_h = (self.now - at).total_seconds() / 3600
            unread_window = 72 if kind == "MENTION" else 30
            read_at = None if age_h < unread_window else at + H(1)
            self.notes.append({"recipient_email": r, "request_id": rid, "kind": kind, "title": title, "body": body,
                               "actor_email": actor, "created_at": at, "read_at": read_at})

    # ---- one request
    def product(self, spec: dict) -> dict[str, Any]:
        if spec.get("opp"):
            o = self.opps[spec["opp"]]
            return {"opportunity_id": o["opportunity_id"], "sku": o["sku"], "product_name": o["product_name"],
                    "franchise": o["franchise"], "product_family": o["product_family"],
                    "source_location": o["source_location"], "source_region": o["source_region"],
                    "dest_location": o["dest_location"], "dest_region": o["dest_region"],
                    "quantity": int(o["transferable_units"]), "unit_cost_usd": o["unit_cost_usd"],
                    "value_usd": o["value_usd"], "freight_est_usd": o["freight_est_usd"], "duty_est_usd": o["duty_est_usd"],
                    "write_off_avoided_usd": o["write_off_avoided_usd"], "net_benefit_usd": o["net_benefit_usd"],
                    "months_to_expiry": o["months_to_expiry"], "registered_in_dest": bool(o["registered_in_dest"]),
                    "export_control": o["export_control"], "justification": o["rationale"], "manual": False,
                    "lead_time_days": o.get("lead_time_days")}
        from backend.domain import lakehouse

        m = spec["manual"]
        with reader.tier_override("synthetic"):
            cost, _ = lakehouse.manual_costing(m["sku"], m["source"], m["dest"], int(m["qty"]))
        if cost is None:
            raise ValueError(f"seed manual request: unknown SKU {m['sku']} in the snapshot")
        return {"opportunity_id": None, "sku": m["sku"], "product_name": cost["product_name"],
                "franchise": cost["franchise"], "product_family": cost["product_family"],
                "source_location": m["source"], "source_region": cost["source_region"], "dest_location": m["dest"],
                "dest_region": cost["dest_region"], "quantity": int(m["qty"]), "unit_cost_usd": cost["unit_cost_usd"],
                "value_usd": cost["value_usd"], "freight_est_usd": cost["freight_est_usd"],
                "duty_est_usd": cost["duty_est_usd"], "write_off_avoided_usd": cost["write_off_avoided_usd"],
                "net_benefit_usd": cost["net_benefit_usd"], "months_to_expiry": cost["months_to_expiry"],
                "registered_in_dest": cost["registered_in_dest"], "export_control": cost["export_control"],
                "justification": m["justification"], "manual": True, "lead_time_days": None}

    def timeline(self, spec: dict) -> dict[str, dt.datetime]:
        ms: dict[str, dt.datetime] = {}
        d = [float(x) for x in spec.get("d", ())]
        col = spec["col"]
        if col == "DRAFT":
            ms["created"] = self.now - H(spec["created_h"])
            return ms
        anchor = spec.get("anchor")
        if anchor:
            kind, wave_key, frac = anchor
            start, end = self.wave_window(wave_key)
            if wave_key == "active":
                end = self.now - H(2)
            at = start + (end - start) * frac
            if kind == "received":
                gi = at - dt.timedelta(days=spec["transit_d"])
                sap = gi - H(spec["gi_after_h"])
                approved = sap - H(spec["sap_after_h"])
                sub = approved - H(sum(d))
            else:
                sub = at - H(spec["reject"]["after_h"]) - H(sum(d))
        else:
            sub = self.now - H(spec["sub_h"])
        ms["created"] = sub - H(3 + (len(spec.get("opp") or "") % 4))
        if spec.get("wave") == "active":
            # drafted at sprint planning (the wave's first day), submitted when the stock was confirmed
            kickoff, _ = self.wave_window("active")
            planned = kickoff + H(9 + sum(ord(ch) for ch in str(spec.get("opp"))) % 20)
            ms["created"] = min(ms["created"], planned)
        ms["submitted"] = sub
        t = sub
        for i, hours in enumerate(d):
            ms[f"act:{ref.STAGES[i]}"] = t
            t = t + H(hours)
            ms[f"dec:{ref.STAGES[i]}"] = t
        if len(d) < 3:
            ms[f"act:{ref.STAGES[len(d)]}"] = t
            if spec.get("reject"):
                ms["rejected"] = t + H(spec["reject"]["after_h"])
            if spec.get("cancel"):
                ms["cancelled"] = t + H(spec["cancel"]["after_h"])
            if spec.get("info"):
                ms["info"] = t + H(spec["info"]["after_h"])
        else:
            ms["approved"] = t
            if col in ("EXECUTION", "DONE"):
                ms["sap"] = t + H(spec["sap_after_h"])
                if spec.get("exec") == "transit" or col == "DONE":
                    ms["gi"] = ms["sap"] + H(spec["gi_after_h"])
                if col == "DONE":
                    ms["gr"] = ms["gi"] + dt.timedelta(days=spec["transit_d"])
        for stage, (_to, _code, _text, after) in (spec.get("reroute") or {}).items():
            ms[f"reroute:{stage}"] = ms[f"act:{stage}"] + H(after)
        if spec.get("nudge_h") is not None:
            ms["nudge"] = self.now - H(spec["nudge_h"])
        latest = max(ms.values())
        if latest > self.now:
            raise ValueError(f"seed spec {spec.get('opp') or spec.get('manual')} ends in the future ({latest})")
        return ms

    def at(self, ms: dict[str, dt.datetime], value: Any) -> dt.datetime:
        if isinstance(value, (int, float)):
            return self.now - H(value)
        milestone, delta = value
        return ms[milestone] + H(delta)

    def build_request(self, spec: dict, rid: str, sto_no: int | None) -> None:
        p = self.product(spec)
        ms = spec["_ms"]
        col = spec["col"]
        requester = q(spec["requester"])
        version = 1
        status = {"DRAFT": "DRAFT", "FINANCE": "IN_REVIEW", "TRADE": "IN_REVIEW", "IBP": "IN_REVIEW",
                  "READY_FOR_SAP": "READY_FOR_SAP", "DONE": "RECEIVED"}.get(col)
        if col == "EXECUTION":
            status = "IN_TRANSIT" if spec.get("exec") == "transit" else "SAP_POSTED"
        if col == "CLOSED":
            status = "REJECTED" if spec.get("reject") else "CANCELLED"
        wave = self.waves[spec["wave"]] if spec.get("wave") else None
        created = ms["created"]
        self.event(created, rid, requester, "create", {"opportunity_id": p["opportunity_id"], "manual": p["manual"]})
        if wave:
            ws = dt.datetime.combine(wave["start_date"], dt.time(14, 0), clock.UTC) - dt.timedelta(days=1)
            assigned = max(created + H(1), ws)
            if assigned > self.now:
                assigned = created + H(0.5)
            self.event(assigned, rid, self.coe, "assign_wave", {"from": None, "to": wave["wave_id"]},
                       extra=f"into {wave['name']}")
            version += 1
        current_stage = None
        steps_out: list[dict] = []
        if col != "DRAFT":
            sub = ms["submitted"]
            req_like = {"franchise": p["franchise"], "source_region": p["source_region"],
                        "dest_region": p["dest_region"], "value_usd": p["value_usd"]}
            decisions = routing.resolve(req_like, self.rules, self.people, sub.date())
            version += 1
            self.event(sub, rid, requester, "submit",
                       {"routing": [{"stage": dd["stage"], "assignee": dd["assignee_email"], "via": dd["assigned_via"],
                                     "rule_id": dd["rule_id"], "warnings": [w["code"] for w in dd["warnings"]]}
                                    for dd in decisions]},
                       extra=f"Finance: {decisions[0]['assignee_name']}")
            n_done = len(spec.get("d", ()))
            for i, dec in enumerate(decisions):
                stage = dec["stage"]
                step = {"_local": len(self.steps) + 1, "request_id": rid, "stage": stage, "seq": dec["seq"],
                        "assignee_email": dec["assignee_email"],
                        "original_assignee_email": dec["rule_approver_email"] if dec["assigned_via"] != "rule" else None,
                        "assigned_via": dec["assigned_via"], "rule_id": dec["rule_id"], "rule_version": dec["rule_version"],
                        "routing_warnings": [w["code"] for w in dec["warnings"]], "status": "WAITING",
                        "sla_hours": dec["sla_hours"], "activated_at": None, "sla_due_at": None, "sla_paused_at": None,
                        "decided_at": None, "decided_by": None, "decision_note": None, "override": False,
                        "nudged_at": None}
                self.steps.append(step)
                steps_out.append(step)
                if dec["assigned_via"] in ("delegate_ooo", "backup_inactive", "fallback_queue"):
                    code = {"delegate_ooo": "OUT_OF_OFFICE", "backup_inactive": "APPROVER_CHANGED_ROLE",
                            "fallback_queue": "OTHER"}[dec["assigned_via"]]
                    self.reroutes.append({"request_id": rid, "_step": step["_local"], "stage": stage,
                                          "from_email": dec["rule_approver_email"], "to_email": dec["assignee_email"],
                                          "reason_code": code, "reason_text": dec["explanation"],
                                          "rule_id": dec["rule_id"], "rule_version": dec["rule_version"],
                                          "actor": requester, "real_user": None, "created_at": sub, "auto": True})
                act = ms.get(f"act:{stage}")
                if act is not None:
                    step["activated_at"] = act
                    step["sla_due_at"] = act + H(dec["sla_hours"])
                    self.notify(act, rid, [step["assignee_email"]], "ASSIGNED",
                                f"{ref.stage_label(stage)} approval: {rid}",
                                f"{p['product_name']} · {p['source_location']} → {p['dest_location']} · "
                                f"${p['value_usd']:,.0f}", actor=requester if i == 0 else None)
                rr = (spec.get("reroute") or {}).get(stage)
                if rr and act is not None:
                    to, code, text, _after = rr
                    to = q(to)
                    when = ms[f"reroute:{stage}"]
                    frm = step["assignee_email"]
                    self.reroutes.append({"request_id": rid, "_step": step["_local"], "stage": stage, "from_email": frm,
                                          "to_email": to, "reason_code": code, "reason_text": text,
                                          "rule_id": dec["rule_id"], "rule_version": dec["rule_version"], "actor": frm,
                                          "real_user": None, "created_at": when, "auto": False})
                    step["original_assignee_email"] = step["original_assignee_email"] or frm
                    step["assignee_email"], step["assigned_via"] = to, "reroute"
                    self.comments.append({"_key": (rid, "reroute", stage), "request_id": rid, "parent": None,
                                          "author_email": frm, "body": f"Rerouted from {self.name(frm)} to "
                                          f"{self.name(to)} ({code}): {text}", "kind": "SYSTEM", "stage": stage,
                                          "created_at": when, "resolved": None})
                    self.event(when, rid, frm, "reroute", {"stage": stage, "from": frm, "to": to, "reason_code": code},
                               stage=stage, extra=f"{self.name(frm)} → {self.name(to)}")
                    self.notify(when, rid, [to], "REROUTED", f"{ref.stage_label(stage)} approval rerouted to you: {rid}",
                                text, actor=frm)
                    version += 1
                if i < n_done:
                    decided = ms[f"dec:{stage}"]
                    note = (spec.get("notes") or {}).get(stage)
                    step.update(status="APPROVED", decided_at=decided, decided_by=step["assignee_email"], decision_note=note)
                    if note:
                        self.comments.append({"_key": (rid, "note", stage), "request_id": rid, "parent": None,
                                              "author_email": step["assignee_email"], "body": note, "kind": "DECISION",
                                              "stage": stage, "created_at": decided, "resolved": None})
                    self.event(decided, rid, step["assignee_email"], "approve", {"stage": stage}, stage=stage)
                    version += 1
                    if i == 2:
                        self.notify(decided, rid, [requester], "APPROVED", f"{rid} is fully approved",
                                    "Finance, Trade and IBP approved — ready for SAP.", actor=step["assignee_email"])
                elif i == n_done:
                    if status == "IN_REVIEW":
                        current_stage = stage
                        step["status"] = "PENDING"
                        if spec.get("info"):
                            info = spec["info"]
                            when = ms["info"]
                            asker = q(info["by"]) or step["assignee_email"]
                            step.update(status="INFO_REQUESTED", sla_paused_at=when)
                            self.comments.append({"_key": (rid, "info"), "request_id": rid, "parent": None,
                                                  "author_email": asker, "body": info["body"], "kind": "QUESTION",
                                                  "stage": stage, "created_at": when, "resolved": None,
                                                  "extra_mentions": [requester]})
                            self.event(when, rid, asker, "request_info", {"stage": stage}, stage=stage)
                            self.notify(when, rid, [requester], "INFO_REQUESTED", f"{self.name(asker)} needs information "
                                        f"on {rid}", info["body"][:160], actor=asker)
                            version += 1
                        if ms.get("nudge"):
                            step["nudged_at"] = ms["nudge"]
                            self.event(ms["nudge"], rid, requester, "nudge", {"stage": stage}, stage=stage)
                            self.notify(ms["nudge"], rid, [step["assignee_email"]], "NUDGE",
                                        f"{self.name(requester)} nudged you on {rid}",
                                        f"{ref.stage_label(stage)} approval is waiting.", actor=requester)
                            version += 1
                        if step["sla_due_at"] and step["status"] == "PENDING" and step["sla_due_at"] < self.now:
                            self.event(step["sla_due_at"], rid, SYSTEM_ACTOR, "sla_breach",
                                       {"stage": stage, "step_id": step["_local"]}, stage=stage)
                            self.notify(step["sla_due_at"], rid, [step["assignee_email"], requester], "SLA_BREACH",
                                        f"{ref.stage_label(stage)} SLA breached on {rid}",
                                        f"Due {step['sla_due_at']:%d %b %H:%M} UTC.")
                    elif spec.get("reject"):
                        current_stage = stage
                        rj = spec["reject"]
                        when = ms["rejected"]
                        step.update(status="REJECTED", decided_at=when, decided_by=step["assignee_email"],
                                    decision_note=rj["reason"])
                        self.comments.append({"_key": (rid, "decision"), "request_id": rid, "parent": None,
                                              "author_email": step["assignee_email"], "body": rj["comment"],
                                              "kind": "DECISION", "stage": stage, "created_at": when, "resolved": None})
                        self.event(when, rid, step["assignee_email"], "reject", {"stage": stage, "reason": rj["reason"]},
                                   stage=stage)
                        self.notify(when, rid, [requester], "REJECTED", f"{rid} was rejected at {ref.stage_label(stage)}",
                                    rj["reason"], actor=step["assignee_email"])
                        version += 1
                    elif spec.get("cancel"):
                        current_stage = stage
                        cc = spec["cancel"]
                        when = ms["cancelled"]
                        step["status"] = "SKIPPED"
                        self.comments.append({"_key": (rid, "cancel"), "request_id": rid, "parent": None,
                                              "author_email": requester,
                                              "body": f"Cancelled by {self.name(requester)}: {cc['reason']}",
                                              "kind": "SYSTEM", "stage": None, "created_at": when, "resolved": None})
                        self.event(when, rid, requester, "cancel", {"reason": cc["reason"]})
                        version += 1
                else:
                    if status in ("REJECTED", "CANCELLED"):
                        step["status"] = "SKIPPED"
        sap = None
        if ms.get("sap"):
            sap_at = ms["sap"]
            sto = f"45{sto_no:08d}"
            sap = {"sto_number": sto, "request_id": rid, "doc_type": "UB", "supplying_plant": p["source_location"],
                   "receiving_plant": p["dest_location"], "sku": p["sku"], "quantity": p["quantity"],
                   "status": "CREATED", "created_by": requester, "created_at": sap_at, "goods_issued_at": None,
                   "goods_received_at": None, "simulated": True,
                   "payload": sap_payload(sto, p["sku"], p["quantity"], p["source_location"], p["dest_location"])}
            self.event(sap_at, rid, requester, "send_to_sap", {"sto_number": sto}, extra=f"STO {sto}")
            self.notify(sap_at, rid, [requester], "SAP_POSTED", f"STO {sto} created for {rid}",
                        "SAP S/4HANA (simulated) stock transport order created.")
            version += 1
            if ms.get("gi"):
                sap.update(status="GOODS_ISSUED", goods_issued_at=ms["gi"])
                self.event(ms["gi"], rid, self.coe, "goods_issue", {"sto_number": sto}, extra=f"STO {sto}")
                version += 1
            if ms.get("gr"):
                sap.update(status="GOODS_RECEIVED", goods_received_at=ms["gr"])
                self.event(ms["gr"], rid, self.coe, "goods_receipt", {"sto_number": sto}, extra=f"STO {sto}")
                self.notify(ms["gr"], rid, [requester], "RECEIVED", f"{rid} received at {p['dest_location']}",
                            f"Goods receipt posted on STO {sto} (simulated).", actor=self.coe)
                version += 1
            self.t["sap_movement_order"].append(sap)
        # free-form comments of the spec
        for i, c in enumerate(spec.get("comments") or []):
            reply = c.get("reply")
            parent = None
            if isinstance(reply, int):
                parent = (rid, "c", reply)
            elif isinstance(reply, str):
                parent = (rid, reply)
            resolved = None
            if c.get("resolved"):
                who, h_ago = c["resolved"]
                resolved = (q(who), self.now - H(h_ago))
            self.comments.append({"_key": (rid, "c", i), "request_id": rid, "parent": parent, "author_email": q(c["by"]),
                                  "body": c["body"], "kind": c.get("kind") or ("COMMENT"), "stage": c.get("stage"),
                                  "created_at": self.at(ms, c["at"]), "resolved": resolved})
        completed = ms.get("gr") or ms.get("rejected") or ms.get("cancelled")
        req = {"request_id": rid, "title": f"{p['product_name']} · {p['source_location']} → {p['dest_location']}",
               "opportunity_id": p["opportunity_id"], "sku": p["sku"], "product_name": p["product_name"],
               "franchise": p["franchise"], "product_family": p["product_family"],
               "source_location": p["source_location"], "source_region": p["source_region"],
               "dest_location": p["dest_location"], "dest_region": p["dest_region"], "quantity": p["quantity"],
               "unit_cost_usd": p["unit_cost_usd"], "value_usd": p["value_usd"], "freight_est_usd": p["freight_est_usd"],
               "duty_est_usd": p["duty_est_usd"], "write_off_avoided_usd": p["write_off_avoided_usd"],
               "net_benefit_usd": p["net_benefit_usd"], "months_to_expiry": p["months_to_expiry"],
               "registered_in_dest": p["registered_in_dest"], "export_control": p["export_control"],
               "priority": spec["priority"],
               "need_by_date": (created + dt.timedelta(days=21)).date() if spec["priority"] in ("HIGH", "CRITICAL") else None,
               "justification": p["justification"], "status": status,
               "current_stage": current_stage if status in ("IN_REVIEW", "REJECTED", "CANCELLED") else None,
               "wave_id": wave["wave_id"] if wave else None, "requester_email": requester, "created_at": created,
               "submitted_at": ms.get("submitted"), "approved_at": ms.get("approved"), "completed_at": completed,
               "updated_at": created, "version": version,
               "tags": request_tags(p["months_to_expiry"], p["export_control"], p["registered_in_dest"], p["manual"])}
        self.t["transfer_request"].append(req)

    # ---- assemble
    def build(self) -> dict[str, list[dict]]:
        specs = [dict(s) for s in SPECS]
        for s in specs:
            s["_ms"] = self.timeline(s)
        specs.sort(key=lambda s: (s["_ms"]["created"], s.get("opp") or s["manual"]["sku"]))
        sto = FIRST_STO_NO
        for i, s in enumerate(specs):
            rid = f"XFER-{FIRST_REQUEST_NO + i:05d}"
            has_sap = s["col"] in ("EXECUTION", "DONE")
            self.build_request(s, rid, sto if has_sap else None)
            if has_sap:
                sto += 1
        self._finish_comments()
        self._finish_ids()
        self.t["person"] = self.people_rows
        self.t["routing_rule"] = self.rules
        self.t["routing_rule_version"] = [
            {"rule_id": r["rule_id"], "version": 1, "snapshot": rule_snapshot(r), "changed_by": self.coe,
             "real_user": None, "changed_at": r["updated_at"], "reason": "Seeded from model/workflow_seed.yml"}
            for r in self.rules]
        self.t["transfer_wave"] = sorted(self.waves.values(), key=lambda w: w["start_date"])
        return self.t

    def _finish_comments(self) -> None:
        people = self.people
        self.comments.sort(key=lambda c: (c["created_at"], str(c["_key"])))
        ids: dict[Any, int] = {}
        for i, c in enumerate(self.comments, start=1):
            ids[c["_key"]] = i
        out = []
        by_id: dict[int, dict] = {}
        for i, c in enumerate(self.comments, start=1):
            parent_id = ids.get(c["parent"]) if c["parent"] else None
            if c["parent"] and parent_id is None:
                raise ValueError(f"seed comment parent {c['parent']} not found")
            thread_id = by_id[parent_id]["thread_id"] if parent_id else i
            mentions = parse_mentions(c["body"], people)
            for m in c.get("extra_mentions") or []:
                if m not in mentions:
                    mentions.append(m)
            resolved = c.get("resolved")
            row = {"comment_id": i, "request_id": c["request_id"], "parent_id": parent_id, "thread_id": thread_id,
                   "author_email": c["author_email"], "real_user": None, "body": c["body"], "kind": c["kind"],
                   "stage": c["stage"], "mentions": mentions, "resolved": bool(resolved),
                   "resolved_by": resolved[0] if resolved else None, "resolved_at": resolved[1] if resolved else None,
                   "created_at": c["created_at"], "edited_at": None}
            by_id[i] = row
            out.append(row)
            if c["kind"] not in ("SYSTEM", "DECISION") and c["_key"][1] != "info":
                kind = "question" if c["kind"] == "QUESTION" else "comment"
                self.event(c["created_at"], c["request_id"], c["author_email"], kind,
                           {"comment_id": i, "thread_id": thread_id, "mentions": mentions})
                req = next(r for r in self.t["transfer_request"] if r["request_id"] == c["request_id"])
                self.notify(c["created_at"], c["request_id"], mentions, "MENTION",
                            f"{self.name(c['author_email'])} mentioned you on {c['request_id']}", c["body"][:160],
                            actor=c["author_email"])
                active = next((s for s in self.steps if s["request_id"] == c["request_id"]
                               and s["status"] in ("PENDING", "INFO_REQUESTED")), None)
                others = [x for x in (req["requester_email"], active["assignee_email"] if active else None)
                          if x not in mentions]
                self.notify(c["created_at"], c["request_id"], others, "COMMENT",
                            f"{self.name(c['author_email'])} commented on {c['request_id']}", c["body"][:160],
                            actor=c["author_email"])
            if resolved:
                self.event(resolved[1], c["request_id"], resolved[0], "resolve", {"comment_id": i})
        self.t["comment"] = out

    def _finish_ids(self) -> None:
        step_ids = {s["_local"]: s["_local"] for s in self.steps}
        self.t["approval_step"] = [{k: v for k, v in s.items() if k != "_local"} | {"step_id": s["_local"]}
                                   for s in self.steps]
        rr = sorted(self.reroutes, key=lambda e: (e["created_at"], e["request_id"]))
        self.t["reroute_event"] = [{k: v for k, v in e.items() if k != "_step"} | {"reroute_id": i, "step_id": step_ids[e["_step"]]}
                                   for i, e in enumerate(rr, start=1)]
        evs = sorted(self.events, key=lambda e: (e["occurred_at"], e["request_id"] or "", e["kind"]))
        self.t["activity_event"] = [e | {"event_id": i} for i, e in enumerate(evs, start=1)]
        last: dict[str, dt.datetime] = {}
        for e in evs:
            if e["request_id"]:
                last[e["request_id"]] = max(last.get(e["request_id"], e["occurred_at"]), e["occurred_at"])
        for r in self.t["transfer_request"]:
            r["updated_at"] = last.get(r["request_id"], r["created_at"])
        ns = sorted(self.notes, key=lambda n: (n["created_at"], n["recipient_email"], n["kind"]))
        self.t["notification"] = [n | {"notification_id": i} for i, n in enumerate(ns, start=1)]


def sap_payload(sto: str, sku: str, qty: int, supplying: str, receiving: str) -> dict[str, Any]:
    return {"connector": "SAP S/4HANA (simulated)", "document": "stock transport order", "doc_type": "UB",
            "sto_number": sto, "supplying_plant": supplying, "receiving_plant": receiving,
            "items": [{"item": 10, "material": sku, "quantity": int(qty), "uom": "EA", "movement_type": "641"}],
            "incoterms": "DAP", "message": f"Stock transport order {sto} created (simulated — no SAP system is called)"}


def build(now: dt.datetime | None = None) -> dict[str, list[dict]]:
    """The full demo dataset as ``{table: rows}`` (local ids starting at 1)."""
    return _Builder(now or clock.now()).build()


def column_counts(data: dict[str, list[dict]]) -> dict[str, int]:
    out = {c: 0 for c, _, _ in ref.COLUMNS}
    for r in data["transfer_request"]:
        out[ref.column_of(r["status"], r.get("current_stage"))] += 1
    return out


# ---------------------------------------------------------------------------------------------- apply to Lakebase

def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def _ids(conn, table: str, column: str, n: int) -> list[int]:
    if n <= 0:
        return []
    schema = get_settings().app_schema
    seq = conn.execute("SELECT pg_get_serial_sequence(%s, %s)", (f'"{schema}".{table}', column)).fetchone()[0]
    rows = conn.execute("SELECT nextval(%s::regclass) FROM generate_series(1, %s)", (seq, n)).fetchall()
    return sorted(int(r[0]) for r in rows)


def _insert(conn, table: str, rows: list[dict], columns: list[str], jsonb: tuple[str, ...] = ()) -> None:
    if not rows:
        return
    stmt = sql.SQL("INSERT INTO {} ({}) VALUES ({})").format(
        _t(table), sql.SQL(", ").join(sql.Identifier(c) for c in columns),
        sql.SQL(", ").join(sql.Placeholder() for _ in columns))
    with conn.cursor() as cur:
        cur.executemany(stmt, [tuple(Jsonb(clean(r.get(c))) if c in jsonb and r.get(c) is not None else r.get(c)
                                     for c in columns) for r in rows])


def apply(conn, data: dict[str, list[dict]], *, actor: str, real_user: str | None, reason: str) -> dict[str, int]:
    """Insert a ``build()`` into the app schema on ``conn`` (inside the caller's transaction)."""
    hist = {r[0]: int(r[1]) for r in conn.execute(sql.SQL("SELECT rule_id, max(version) FROM {} GROUP BY rule_id")
                                                  .format(_t("routing_rule_version"))).fetchall()}
    person_cols = ["email", "display_name", "title", "function", "franchise", "region", "active", "ooo_from", "ooo_to",
                   "delegate_email", "is_synthetic", "avatar_hue", "created_at", "updated_at"]
    _insert(conn, "person", data["person"], person_cols)
    rules = []
    versions = []
    vmap: dict[str, int] = {}
    for r in data["routing_rule"]:
        v = hist.get(r["rule_id"], 0) + 1
        vmap[r["rule_id"]] = v
        rr = dict(r, version=v)
        if v > 1:
            rr["updated_at"] = clock.now()
            rr["updated_by"] = actor
        rules.append(rr)
        versions.append({"rule_id": r["rule_id"], "version": v, "snapshot": rule_snapshot(rr), "changed_by": actor if v > 1
                         else r["updated_by"], "real_user": real_user, "changed_at": rr["updated_at"],
                         "reason": reason if v > 1 else "Seeded from model/workflow_seed.yml"})
    rule_cols = ["rule_id", "stage", "franchise", "source_region", "dest_region", "min_value_usd", "max_value_usd",
                 "approver_email", "backup_email", "sla_hours", "priority", "active", "notes", "version", "updated_by",
                 "updated_at"]
    _insert(conn, "routing_rule", rules, rule_cols)
    _insert(conn, "routing_rule_version", versions,
            ["rule_id", "version", "snapshot", "changed_by", "real_user", "changed_at", "reason"], jsonb=("snapshot",))
    _insert(conn, "transfer_wave", data["transfer_wave"],
            ["wave_id", "name", "start_date", "end_date", "status", "goal", "capacity_value_usd", "capacity_requests",
             "created_by", "created_at", "updated_at"])
    req_cols = ["request_id", "title", "opportunity_id", "sku", "product_name", "franchise", "product_family",
                "source_location", "source_region", "dest_location", "dest_region", "quantity", "unit_cost_usd",
                "value_usd", "freight_est_usd", "duty_est_usd", "write_off_avoided_usd", "net_benefit_usd",
                "months_to_expiry", "registered_in_dest", "export_control", "priority", "need_by_date", "justification",
                "status", "current_stage", "wave_id", "requester_email", "created_at", "submitted_at", "approved_at",
                "completed_at", "updated_at", "version", "tags"]
    _insert(conn, "transfer_request", data["transfer_request"], req_cols)
    # BIGSERIAL tables: take ids from the table's own sequence (monotonic across resets — the feed cursor relies on it)
    step_ids = dict(zip([s["step_id"] for s in data["approval_step"]],
                        _ids(conn, "approval_step", "step_id", len(data["approval_step"]))))
    steps = [dict(s, step_id=step_ids[s["step_id"]], rule_version=vmap.get(s["rule_id"]) if s.get("rule_id") else None)
             for s in data["approval_step"]]
    _insert(conn, "approval_step", steps,
            ["step_id", "request_id", "stage", "seq", "assignee_email", "original_assignee_email", "assigned_via",
             "rule_id", "rule_version", "routing_warnings", "status", "sla_hours", "activated_at", "sla_due_at",
             "sla_paused_at", "decided_at", "decided_by", "decision_note", "override", "nudged_at"])
    rr_ids = _ids(conn, "reroute_event", "reroute_id", len(data["reroute_event"]))
    reroutes = [dict(e, reroute_id=rr_ids[i], step_id=step_ids[e["step_id"]],
                     rule_version=vmap.get(e["rule_id"]) if e.get("rule_id") else None)
                for i, e in enumerate(data["reroute_event"])]
    _insert(conn, "reroute_event", reroutes,
            ["reroute_id", "request_id", "step_id", "stage", "from_email", "to_email", "reason_code", "reason_text",
             "rule_id", "rule_version", "actor", "real_user", "created_at", "auto"])
    c_ids = dict(zip([c["comment_id"] for c in data["comment"]], _ids(conn, "comment", "comment_id", len(data["comment"]))))
    comments = [dict(c, comment_id=c_ids[c["comment_id"]], parent_id=c_ids.get(c["parent_id"]) if c["parent_id"] else None,
                     thread_id=c_ids[c["thread_id"]]) for c in data["comment"]]
    _insert(conn, "comment", comments,
            ["comment_id", "request_id", "parent_id", "thread_id", "author_email", "real_user", "body", "kind", "stage",
             "mentions", "resolved", "resolved_by", "resolved_at", "created_at", "edited_at"])
    _insert(conn, "sap_movement_order", data["sap_movement_order"],
            ["sto_number", "request_id", "doc_type", "supplying_plant", "receiving_plant", "sku", "quantity", "status",
             "created_by", "created_at", "goods_issued_at", "goods_received_at", "simulated", "payload"],
            jsonb=("payload",))
    ev_ids = _ids(conn, "activity_event", "event_id", len(data["activity_event"]))
    events = []
    for i, e in enumerate(data["activity_event"]):
        payload = dict(e["payload"]) if isinstance(e.get("payload"), dict) else e.get("payload")
        if isinstance(payload, dict):
            if "comment_id" in payload and payload["comment_id"] in c_ids:
                payload["comment_id"] = c_ids[payload["comment_id"]]
            if "thread_id" in payload and payload["thread_id"] in c_ids:
                payload["thread_id"] = c_ids[payload["thread_id"]]
            if e.get("kind") == "sla_breach" and payload.get("step_id") in step_ids:
                payload["step_id"] = step_ids[payload["step_id"]]
        events.append(dict(e, event_id=ev_ids[i], payload=payload))
    _insert(conn, "activity_event", events,
            ["event_id", "occurred_at", "request_id", "actor_email", "real_user", "kind", "summary", "payload"],
            jsonb=("payload",))
    n_ids = _ids(conn, "notification", "notification_id", len(data["notification"]))
    _insert(conn, "notification", [dict(n, notification_id=n_ids[i]) for i, n in enumerate(data["notification"])],
            ["notification_id", "recipient_email", "request_id", "kind", "title", "body", "actor_email", "created_at",
             "read_at"])
    n_req = len(data["transfer_request"])
    conn.execute(sql.SQL("SELECT setval({}::regclass, GREATEST((SELECT last_value FROM {}), %s))").format(
        sql.Literal(f'"{get_settings().app_schema}".transfer_request_seq'), _t("transfer_request_seq")),
        (FIRST_REQUEST_NO + n_req - 1,))
    n_sto = len(data["sap_movement_order"])
    if n_sto:
        conn.execute(sql.SQL("SELECT setval({}::regclass, GREATEST((SELECT last_value FROM {}), %s))").format(
            sql.Literal(f'"{get_settings().app_schema}".sap_sto_seq'), _t("sap_sto_seq")), (FIRST_STO_NO + n_sto - 1,))
    return {t: len(data.get(t, [])) for t in TABLE_ORDER}


# ---------------------------------------------------------------------------------------------- startup + reset

_SEED_LOCK = 7_420_261_210
_state_lock = threading.Lock()
_state: dict[str, Any] = {"status": "pending", "counts": {}, "error": None}


def state() -> dict[str, Any]:
    with _state_lock:
        return {"status": _state["status"], "counts": dict(_state["counts"]), "error": _state["error"]}


def _set_state(**kw: Any) -> None:
    with _state_lock:
        _state.update(kw)


def _after_change() -> None:
    from backend.core.identity import invalidate_directory
    from backend.domain import repo

    invalidate_directory()
    roles.invalidate()
    repo.mark_seeded(True)


def seed_if_empty() -> dict[str, Any]:
    """Seed the app schema when it holds no people yet (first start). Never raises."""
    try:
        with lakebase.connection() as conn:
            with conn.transaction():
                conn.execute("SELECT pg_advisory_xact_lock(%s)", (_SEED_LOCK,))
                n = conn.execute(sql.SQL("SELECT count(*) FROM {}").format(_t("person"))).fetchone()[0]
                if n:
                    counts = {"people": int(n)}
                    _set_state(status="exists", counts=counts, error=None)
                    _after_change()
                    return state()
                _set_state(status="running")
                data = build()
                counts = apply(conn, data, actor=ref.fallback_queue_email(), real_user=None,
                               reason="Seeded from model/workflow_seed.yml")
                audit.record(conn, SYSTEM_ACTOR, "demo.seed", "app_schema", get_settings().app_schema,
                             after=counts, reason="first start on an empty app schema")
        _set_state(status="seeded", counts=counts, error=None)
        _after_change()
        log.info("seeded the app schema: %s", counts)
    except Exception as exc:  # noqa: BLE001 — startup must never crash; /api/health reports it
        detail = getattr(exc, "detail", None) or f"{type(exc).__name__}: {str(exc)[:240]}"
        log.warning("seed failed: %s", detail)
        _set_state(status="failed", error=detail)
    return state()


def reset_demo(actor, reason: str | None) -> dict[str, Any]:
    """``POST /api/admin/reset-demo`` — delete and re-seed ONLY the demo data (never app_role / audit_trail /
    e_signature; routing_rule_version is append-only, so rule versions continue). Admin (real user)."""
    from backend.core import writes
    from backend.domain.schema import RESET_ORDER

    r = (reason or "").strip()
    if len(r) < 3:
        raise ValidationFailed("a reason (at least 3 characters) is required to reset the demo", code="reason_required")
    with writes.transaction() as conn:
        roles.require(actor, "admin")
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (_SEED_LOCK,))
        before = {t: int(conn.execute(sql.SQL("SELECT count(*) FROM {}").format(_t(t))).fetchone()[0])
                  for t in RESET_ORDER}
        for table in RESET_ORDER:
            conn.execute(sql.SQL("DELETE FROM {}").format(_t(table)))
        data = build()
        counts = apply(conn, data, actor=actor.email, real_user=actor.real_email, reason=f"Admin › Reset demo: {r}")
        audit.record(conn, actor.email, "demo.reset", "app_schema", get_settings().app_schema, before=before,
                     after=counts, reason=r, real_user=actor.real_email)
    _set_state(status="seeded", counts=counts, error=None)
    _after_change()
    return {"ok": True, "counts": counts}


def require_admin(actor) -> None:
    if not roles.is_admin(getattr(actor, "real_email", "")):
        raise Forbidden("this action requires the admin role")


__all__ = ["build", "apply", "seed_if_empty", "reset_demo", "state", "column_counts", "SPECS", "EXPECTED_COLUMNS",
           "StoreUnavailable"]
