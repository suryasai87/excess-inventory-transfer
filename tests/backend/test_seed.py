"""The demo seed (CONTRACT §8): board counts, planted traps, comment threads, waves, cycle times — in memory and after
it is applied to a real PostgreSQL (the synthetic view and Lakebase must tell the same story)."""
from __future__ import annotations

import datetime as dt
import re
from collections import Counter

import pytest
from conftest import needs_pg, p

from backend.domain import reference as ref
from backend.domain import seed

NOW = dt.datetime(2026, 12, 9, 12, 0, tzinfo=dt.timezone.utc)


@pytest.fixture(scope="module")
def data():
    return seed.build(NOW)


def steps_of(data, rid):
    return sorted([s for s in data["approval_step"] if s["request_id"] == rid], key=lambda s: s["seq"])


def req_by_opp(data, opp):
    return next(r for r in data["transfer_request"] if r["opportunity_id"] == opp)


def test_board_columns_match_the_contract(data):
    assert len(data["transfer_request"]) == 38
    assert seed.column_counts(data) == seed.EXPECTED_COLUMNS
    statuses = Counter(r["status"] for r in data["transfer_request"])
    assert statuses["SAP_POSTED"] == 2 and statuses["IN_TRANSIT"] == 2 and statuses["REJECTED"] == 2
    assert statuses["CANCELLED"] == 1
    manual = [r for r in data["transfer_request"] if r["opportunity_id"] is None]
    assert len(manual) == 2
    ids = [r["request_id"] for r in data["transfer_request"]]
    assert all(re.fullmatch(r"XFER-1\d{4}", i) for i in ids) and len(set(ids)) == 38
    opps = [r["opportunity_id"] for r in data["transfer_request"] if r["opportunity_id"]]
    assert len(opps) == len(set(opps)) == 36


def test_all_planted_traps_are_present(data):
    ooo = steps_of(data, req_by_opp(data, "OPP-0012")["request_id"])[0]
    assert (ooo["status"], ooo["assignee_email"], ooo["assigned_via"]) == ("PENDING", p("sofia.marchetti"), "delegate_ooo")
    inactive = steps_of(data, req_by_opp(data, "OPP-0006")["request_id"])[0]
    assert (inactive["assignee_email"], inactive["assigned_via"]) == (p("priya.raman"), "backup_inactive")
    vision = next(r for r in data["transfer_request"] if r["opportunity_id"] is None and r["status"] == "IN_REVIEW")
    assert (vision["franchise"], vision["source_location"], vision["dest_location"]) == ("Vision", "BR-CPS", "US-IND")
    gap = steps_of(data, vision["request_id"])[0]
    assert gap["assigned_via"] == "fallback_queue" and gap["routing_warnings"] == ["ROUTING_GAP"]
    surgery = [r for r in data["transfer_request"] if r["franchise"] == "Surgery" and r["dest_region"] == "EMEA"
               and r["status"] == "IN_REVIEW" and r["current_stage"] == "IBP"]
    assert surgery and "AMBIGUOUS_RULES" in steps_of(data, surgery[0]["request_id"])[2]["routing_warnings"]
    vp = [r for r in data["transfer_request"] if r["status"] == "IN_REVIEW" and r["current_stage"] == "FINANCE"
          and r["value_usd"] >= 400_000]
    assert vp and steps_of(data, vp[0]["request_id"])[0]["assignee_email"] == p("elena.kovacs")
    rejected = req_by_opp(data, "OPP-0034")
    assert rejected["status"] == "REJECTED" and rejected["current_stage"] == "TRADE"
    assert any(c["kind"] == "DECISION" and c["request_id"] == rejected["request_id"] for c in data["comment"])
    info = [s for s in data["approval_step"] if s["status"] == "INFO_REQUESTED"]
    assert len(info) == 1
    q = [c for c in data["comment"] if c["request_id"] == info[0]["request_id"] and c["kind"] == "QUESTION"]
    assert q and not q[0]["resolved"]


def test_one_breached_and_one_warning_finance_step(data):
    from backend.domain.views import sla_of

    states = Counter(sla_of(s, NOW)[0] for s in data["approval_step"] if s["stage"] == "FINANCE"
                     and s["status"] in ("PENDING", "INFO_REQUESTED"))
    assert states["breached"] == 1 and states["warning"] == 1


def test_manual_reroutes_include_a_repeated_pair(data):
    manual = [e for e in data["reroute_event"] if not e["auto"]]
    assert 3 <= len(manual) <= 4
    pairs = Counter((e["rule_id"], e["to_email"]) for e in manual)
    assert pairs[("RR-TRD-010", p("annelies.devries"))] == 2
    auto = [e for e in data["reroute_event"] if e["auto"]]
    assert {e["reason_code"] for e in auto} == {"OUT_OF_OFFICE", "APPROVER_CHANGED_ROLE", "OTHER"}


def test_comments_threads_and_mentions(data):
    comments = data["comment"]
    roots = [c for c in comments if c["parent_id"] is None]
    assert len(comments) >= 25 and len(roots) >= 12
    assert sum(1 for c in comments if c["mentions"]) >= 8
    assert any(c["resolved"] for c in roots) and any(c["kind"] == "QUESTION" for c in roots)
    replies = [c for c in comments if c["parent_id"]]
    assert replies and all(next(r for r in comments if r["comment_id"] == c["parent_id"])["thread_id"] == c["thread_id"]
                           for c in replies)
    assert all("@" not in c["body"] or c["mentions"] for c in comments if c["kind"] != "SYSTEM")
    assert all(e.endswith("@halcyon-medtech.example") for c in comments for e in c["mentions"])
    mention_notes = [n for n in data["notification"] if n["kind"] == "MENTION"]
    assert mention_notes


def test_done_requests_cycle_in_one_and_a_half_to_four_days(data):
    done = [r for r in data["transfer_request"] if r["status"] == "RECEIVED"]
    assert len(done) == 5
    for r in done:
        days = (r["approved_at"] - r["submitted_at"]).total_seconds() / 86400
        assert 1.5 <= days <= 4.0, (r["request_id"], days)


def test_waves_relative_to_today(data):
    waves = {w["status"]: [] for w in data["transfer_wave"]}
    for w in data["transfer_wave"]:
        waves[w["status"]].append(w)
    assert {k: len(v) for k, v in waves.items()} == {"CLOSED": 1, "ACTIVE": 1, "PLANNED": 2}
    active = waves["ACTIVE"][0]
    assert active["start_date"].weekday() == 0 and active["start_date"] <= NOW.date() <= active["end_date"]
    open_reqs = [r for r in data["transfer_request"] if r["status"] in ref.OPEN_STATUSES]
    in_active = [r for r in open_reqs if r["wave_id"] == active["wave_id"]]
    assert 0.55 <= len(in_active) / len(open_reqs) <= 0.65
    closed_done = [r for r in data["transfer_request"] if r["wave_id"] == waves["CLOSED"][0]["wave_id"]
                   and r["status"] == "RECEIVED"]
    cs, ce = waves["CLOSED"][0]["start_date"], waves["CLOSED"][0]["end_date"]
    assert closed_done and all(cs <= r["completed_at"].date() <= ce for r in closed_done)


def test_sap_orders_and_history(data):
    stos = [o["sto_number"] for o in data["sap_movement_order"]]
    assert len(stos) == 9 and all(re.fullmatch(r"45\d{8}", s) for s in stos)
    kinds = Counter(e["kind"] for e in data["activity_event"])
    assert kinds["submit"] == 34 and kinds["approve"] >= 40 and kinds["goods_receipt"] == 5
    times = [e["occurred_at"] for e in data["activity_event"]]
    assert times == sorted(times) and max(times) <= NOW
    assert all(e["request_id"] for e in data["activity_event"])


def test_build_is_deterministic(data):
    again = seed.build(NOW)
    strip = lambda rows: [{k: v for k, v in r.items()} for r in rows]  # noqa: E731
    for table in ("transfer_request", "approval_step", "comment", "reroute_event"):
        assert strip(again[table]) == strip(data[table]), table


@needs_pg
def test_seed_applies_to_postgres_and_matches_the_synthetic_view(client, seeded, monkeypatch):
    s = seeded
    assert s.one("SELECT count(*) FROM {s}.transfer_request") == 38
    assert s.one("SELECT count(*) FROM {s}.routing_rule_version") == 30
    assert s.one("SELECT count(*) FROM {s}.audit_trail WHERE action = 'demo.seed'") == 1
    live = client.get("/api/board").json()
    assert live["source"] == "lakebase"
    live_counts = {c["id"]: c["count"] for c in live["data"]["columns"]}
    assert live_counts == seed.EXPECTED_COLUMNS
    s.outage(True)
    syn = client.get("/api/board").json()
    assert syn["source"] == "synthetic"
    assert {c["id"]: c["count"] for c in syn["data"]["columns"]} == live_counts
    s.outage(False)
    # a second start does not seed twice
    st = seed.seed_if_empty()
    assert st["status"] == "exists" and s.one("SELECT count(*) FROM {s}.transfer_request") == 38
    assert re.fullmatch(r"\d+", str(s.one("SELECT last_value FROM {s}.transfer_request_seq")))
