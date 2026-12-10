"""Routing engine golden vectors (CONTRACT §5) — pure functions over the shipped seed rules and people."""
from __future__ import annotations

import datetime as dt

import pytest
from conftest import p

from backend.domain import reference as ref
from backend.domain import routing
from backend.domain.people import seed_people
from backend.domain.seed import seed_rules

TODAY = dt.date(2026, 12, 9)
NOW = dt.datetime(2026, 12, 9, 12, 0, tzinfo=dt.timezone.utc)


@pytest.fixture
def world():
    people = {x["email"]: x for x in seed_people(TODAY)}
    return seed_rules(NOW), people


def route(world, franchise, src, dst, value, today=TODAY):
    rules, people = world
    return {d["stage"]: d for d in routing.resolve({"franchise": franchise, "source_region": src, "dest_region": dst,
                                                    "value_usd": value}, rules, people, today)}


def codes(d):
    return [w["code"] for w in d["warnings"]]


# ---------------------------------------------------------------------------------------------- planted traps

def test_out_of_office_routes_to_delegate(world):
    d = route(world, "Orthopaedics", "EMEA", "NA", 120_000)["FINANCE"]
    assert d["rule_id"] == "RR-FIN-002" and d["assignee_email"] == p("sofia.marchetti")
    assert d["assigned_via"] == "delegate_ooo" and codes(d) == ["OUT_OF_OFFICE"]
    assert d["rule_approver_email"] == p("lukas.brenner")
    assert d["explanation"].startswith("RR-FIN-002 (Orthopaedics · EMEA → any) → Lukas Brenner, out of office until")
    assert d["explanation"].endswith("→ delegate Sofia Marchetti")


def test_back_in_office_routes_to_the_rule_approver(world):
    later = TODAY + dt.timedelta(days=30)
    d = route(world, "Orthopaedics", "EMEA", "NA", 120_000, today=later)["FINANCE"]
    assert d["assignee_email"] == p("lukas.brenner") and d["assigned_via"] == "rule" and codes(d) == []


def test_inactive_approver_routes_to_backup(world):
    d = route(world, "Cardiovascular", "EMEA", "LATAM", 150_000)["FINANCE"]
    assert d["rule_id"] == "RR-FIN-010" and d["assignee_email"] == p("priya.raman")
    assert d["assigned_via"] == "backup_inactive" and codes(d) == ["INACTIVE_APPROVER"]
    assert "Henrik Olsen, inactive → backup Priya Raman" in d["explanation"]


def test_inactive_without_backup_goes_to_the_fallback_queue(world):
    rules, people = world
    rules = [dict(r, backup_email=None) if r["rule_id"] == "RR-FIN-010" else r for r in rules]
    d = route((rules, people), "Cardiovascular", "EMEA", "LATAM", 150_000)["FINANCE"]
    assert d["assignee_email"] == ref.fallback_queue_email() and d["assigned_via"] == "backup_inactive"


def test_vision_from_latam_is_a_routing_gap(world):
    d = route(world, "Vision", "LATAM", "NA", 12_000)["FINANCE"]
    assert d["rule_id"] is None and d["assigned_via"] == "fallback_queue"
    assert d["assignee_email"] == p("sam.okafor") and codes(d) == ["ROUTING_GAP"]
    assert d["candidates"] == []


def test_surgery_to_emea_is_ambiguous_at_ibp(world):
    d = route(world, "Surgery", "NA", "EMEA", 160_000)["IBP"]
    assert d["rule_id"] == "RR-IBP-005" and d["assignee_email"] == p("ingrid.solberg")
    assert codes(d) == ["AMBIGUOUS_RULES"]
    assert [c["rule_id"] for c in d["candidates"]][:3] == ["RR-IBP-005", "RR-IBP-006", "RR-IBP-004"]
    assert "ambiguous" in d["explanation"]


def test_value_threshold_sends_large_moves_to_the_vp(world):
    d = route(world, "Neurovascular", "NA", "EMEA", 831_189)["FINANCE"]
    assert d["rule_id"] == "RR-FIN-020" and d["assignee_email"] == p("elena.kovacs") and codes(d) == []
    just_below = route(world, "Neurovascular", "NA", "EMEA", 399_999.99)["FINANCE"]
    assert just_below["rule_id"] == "RR-FIN-012"
    exactly = route(world, "Neurovascular", "NA", "EMEA", 400_000)["FINANCE"]
    assert exactly["rule_id"] == "RR-FIN-020"


# ---------------------------------------------------------------------------------------------- ordering rules

def test_wildcard_matches_any_value_and_specificity_beats_wildcards(world):
    d = route(world, "Cardiovascular", "NA", "EMEA", 50_000)["FINANCE"]
    assert d["rule_id"] == "RR-FIN-009"          # Cardio · NA (spec 2) beats Cardio · * (spec 1)
    apac = route(world, "Cardiovascular", "APAC", "NA", 50_000)["FINANCE"]
    assert apac["rule_id"] == "RR-FIN-011"       # only the wildcard rule matches APAC
    trade = route(world, "Surgery", "NA", "LATAM", 50_000)["TRADE"]
    assert trade["rule_id"] == "RR-TRD-004" and trade["assignee_email"] == p("lucia.ferreira")


def test_priority_beats_specificity(world):
    d = route(world, "Cardiovascular", "NA", "EMEA", 50_000)["TRADE"]
    assert d["rule_id"] == "RR-TRD-010"          # priority 50 (franchise only) beats priority 100 (dest region)
    assert d["assignee_email"] == p("rachel.stein")
    vp = route(world, "Orthopaedics", "NA", "EMEA", 500_000)["FINANCE"]
    assert vp["rule_id"] == "RR-FIN-020"         # priority 10 beats the franchise × region rule


def test_rule_id_breaks_full_ties_and_bounded_bands_add_specificity():
    rules = [
        {"rule_id": "RR-FIN-002", "stage": "FINANCE", "franchise": "*", "source_region": "*", "dest_region": "*",
         "min_value_usd": 0, "max_value_usd": None, "approver_email": "a@x.example", "priority": 100, "active": True},
        {"rule_id": "RR-FIN-001", "stage": "FINANCE", "franchise": "*", "source_region": "*", "dest_region": "*",
         "min_value_usd": 0, "max_value_usd": None, "approver_email": "a@x.example", "priority": 100, "active": True},
        {"rule_id": "RR-FIN-003", "stage": "FINANCE", "franchise": "*", "source_region": "*", "dest_region": "*",
         "min_value_usd": 0, "max_value_usd": 50_000, "approver_email": "b@x.example", "priority": 100, "active": True},
        {"rule_id": "RR-FIN-004", "stage": "FINANCE", "franchise": "X", "source_region": "*", "dest_region": "*",
         "min_value_usd": 0, "max_value_usd": None, "approver_email": "c@x.example", "priority": 100, "active": False},
    ]
    people = {e: {"email": e, "display_name": e, "active": True} for e in ("a@x.example", "b@x.example", "c@x.example")}
    big = routing.resolve_stage("FINANCE", {"franchise": "X", "source_region": "NA", "dest_region": "EMEA",
                                            "value_usd": 60_000}, rules, people, TODAY)
    assert big["rule_id"] == "RR-FIN-001" and big["warnings"] == []      # same approver: tie is not ambiguous
    small = routing.resolve_stage("FINANCE", {"franchise": "X", "source_region": "NA", "dest_region": "EMEA",
                                              "value_usd": 10_000}, rules, people, TODAY)
    assert small["rule_id"] == "RR-FIN-003"      # bounded band = +1 specificity; inactive RR-FIN-004 never matches
    assert routing.specificity(rules[2]) == 1 and routing.specificity(rules[0]) == 0


def test_sla_hours_come_from_the_rule_or_the_stage_default(world):
    rules, people = world
    rules = [dict(r, sla_hours=12) if r["rule_id"] == "RR-TRD-002" else r for r in rules]
    ds = route((rules, people), "Orthopaedics", "NA", "EMEA", 10_000)
    assert ds["FINANCE"]["sla_hours"] == 48 and ds["TRADE"]["sla_hours"] == 12 and ds["IBP"]["sla_hours"] == 24


# ---------------------------------------------------------------------------------------------- coverage + insights

def test_coverage_finds_the_gap_and_the_ambiguity(world):
    rules, people = world
    cov = routing.coverage(rules, people, TODAY, ref.franchise_order(), list(ref.REGION_ORDER))
    fin = {(c["franchise"], c["region"]): c for c in cov["FINANCE"]}
    assert fin[("Vision", "LATAM")]["warnings"] == ["ROUTING_GAP"]
    assert fin[("Orthopaedics", "EMEA")]["assignee_email"] == p("sofia.marchetti")
    assert {c["franchise"] for c in cov["TRADE"]} == {"*"} and len(cov["TRADE"]) == 4
    ibp = {(c["franchise"], c["region"]): c for c in cov["IBP"]}
    assert ibp[("Surgery", "EMEA")]["warnings"] == ["AMBIGUOUS_RULES"]


def test_insights_cover_every_kind(world):
    rules, people = world
    reroutes = [{"request_id": f"XFER-1000{i}", "rule_id": "RR-TRD-010", "to_email": p("annelies.devries"),
                 "reason_code": "WRONG_REGION", "auto": False} for i in (1, 2)]
    ins = {i["kind"]: i for i in routing.insights(rules, people, TODAY, ref.franchise_order(), list(ref.REGION_ORDER),
                                                  [], reroutes)}
    assert set(ins) == {"INACTIVE_APPROVER", "OUT_OF_OFFICE", "ROUTING_GAP", "AMBIGUOUS_RULES", "REPEATED_REROUTE"}
    assert ins["INACTIVE_APPROVER"]["suggestion"]["changes"]["approver_email"] == p("priya.raman")
    gap = ins["ROUTING_GAP"]["suggestion"]
    assert gap["action"] == "create_rule" and gap["rule"]["rule_id"] == "RR-FIN-021"
    assert gap["rule"]["approver_email"] == p("aisha.bello")
    amb = ins["AMBIGUOUS_RULES"]["suggestion"]
    assert amb["action"] == "deactivate_rule" and amb["rule_id"] == "RR-IBP-005"     # the newer rule
    assert ins["REPEATED_REROUTE"]["suggestion"]["changes"] == {"approver_email": p("annelies.devries")}
    assert ins["OUT_OF_OFFICE"]["suggestion"] is None
    one = routing.insights(rules, people, TODAY, ref.franchise_order(), list(ref.REGION_ORDER), [], reroutes[:1])
    assert "REPEATED_REROUTE" not in {i["kind"] for i in one}


def test_public_decision_has_exactly_the_contract_keys(world):
    rules, people = world
    d = routing.resolve({"franchise": "Vision", "source_region": "NA", "dest_region": "EMEA", "value_usd": 1}, rules,
                        people, TODAY)[0]
    assert set(routing.public_decision(d)) == {"stage", "seq", "assignee_email", "assignee_name", "assigned_via",
                                               "rule_id", "rule_version", "sla_hours", "warnings", "explanation",
                                               "candidates"}
