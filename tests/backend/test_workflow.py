"""The workflow state machine against a real PostgreSQL: every action, the write order 400 → 503 → 403 → 409,
overrides, idempotent replay, the SLA pause on info requests, reroutes and the database guards."""
from __future__ import annotations

import re

import psycopg
import pytest
from conftest import DEPLOYER, OUTSIDER, act, as_user, detail, needs_pg, p, persona, shift_clock

pytestmark = needs_pg

ETHAN = persona("ethan.brooks")
SAM = persona("sam.okafor")


def create(client, opp: str, headers=ETHAN, **extra) -> dict:
    body = {"opportunity_id": opp, "justification": "Expiry risk at the source; the destination is short.",
            "priority": "HIGH", **extra}
    r = client.post("/api/requests", json=body, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


def active(d: dict) -> dict:
    return next(s for s in d["steps"] if s["status"] in ("PENDING", "INFO_REQUESTED"))


def events(seeded, rid: str, kind: str | None = None) -> list[tuple]:
    q = "SELECT kind, actor_email, real_user FROM {s}.activity_event WHERE request_id = %s"
    params: list = [rid]
    if kind:
        q += " AND kind = %s"
        params.append(kind)
    return seeded.query(q + " ORDER BY event_id", params)


# ---------------------------------------------------------------------------------------------- happy path

def test_full_lifecycle_create_submit_three_approvals_sap_receipt(client, seeded):
    d = create(client, "OPP-0042")
    rid = d["request_id"]
    assert re.fullmatch(r"XFER-1\d{4}", rid) and d["status"] == "DRAFT" and d["version"] == 1
    assert set(d["allowed_actions"]) >= {"submit", "cancel", "assign_wave"}
    d = act(client, rid, "submit", ETHAN)
    assert d["status"] == "IN_REVIEW" and d["column"] == "FINANCE" and d["version"] == 2
    fin = active(d)
    assert fin["stage"] == "FINANCE" and fin["assignee"]["email"] == p("dana.whitfield") and fin["rule_id"] == "RR-FIN-001"
    assert [s["status"] for s in d["steps"]] == ["PENDING", "WAITING", "WAITING"] and fin["sla_state"] == "ok"
    assert seeded.one("SELECT count(*) FROM {s}.notification WHERE recipient_email = %s AND kind = 'ASSIGNED' "
                      "AND request_id = %s", (p("dana.whitfield"), rid)) == 1
    d = act(client, rid, "approve", persona("dana.whitfield"), note="Margin checked.")
    assert d["column"] == "TRADE" and active(d)["assignee"]["email"] == p("annelies.devries")
    d = act(client, rid, "approve", persona("annelies.devries"))
    assert d["column"] == "IBP" and active(d)["assignee"]["email"] == p("ingrid.solberg")
    d = act(client, rid, "approve", persona("ingrid.solberg"))
    assert d["status"] == "READY_FOR_SAP" and d["current_stage"] is None and d["approved_at"]
    assert d["allowed_actions"] == []        # the IBP approver may do nothing more
    assert "send_to_sap" in detail(client, rid, ETHAN)["allowed_actions"]
    d = act(client, rid, "send_to_sap", ETHAN)
    assert d["status"] == "SAP_POSTED" and re.fullmatch(r"45\d{8}", d["sap_order"]["sto_number"])
    assert d["sap_order"]["simulated"] is True and d["sap_order"]["status"] == "CREATED"
    d = act(client, rid, "goods_issue", SAM)
    assert d["status"] == "IN_TRANSIT" and d["sap_order"]["status"] == "GOODS_ISSUED"
    d = act(client, rid, "goods_receipt", SAM)
    assert d["status"] == "RECEIVED" and d["column"] == "DONE" and d["completed_at"]
    assert d["sap_order"]["status"] == "GOODS_RECEIVED" and d["version"] == 8
    kinds = [k for k, *_ in events(seeded, rid)]
    assert kinds == ["create", "submit", "approve", "approve", "approve", "send_to_sap", "goods_issue", "goods_receipt"]
    assert all(real == DEPLOYER for _, _, real in events(seeded, rid))          # real user next to the persona
    audits = seeded.query("SELECT action, actor, real_user FROM {s}.audit_trail WHERE entity_id = %s ORDER BY audit_id",
                          (rid,))
    assert [a for a, *_ in audits][:2] == ["request.create", "request.submit"] and len(audits) == 8
    assert audits[2][1] == p("dana.whitfield") and audits[2][2] == DEPLOYER


def test_create_manual_request_costs_from_gold_and_submit_in_one_call(client, seeded):
    r = client.post("/api/requests", json={"sku": "VIS-IO-1153", "source_location": "MX-MEX", "dest_location": "US-IND",
                                           "quantity": 100, "justification": "Overstock in Mexico City",
                                           "priority": "MEDIUM", "submit": True}, headers=persona("valentina.rossi"))
    assert r.status_code == 201, r.text
    d = r.json()
    assert d["status"] == "IN_REVIEW" and d["opportunity_id"] is None and "manual" in d["tags"]
    assert d["unit_cost_usd"] == pytest.approx(84528.18 / 363, abs=0.01) and d["value_usd"] > 0
    fin = active(d)
    assert fin["assigned_via"] == "fallback_queue" and fin["routing_warnings"] == ["ROUTING_GAP"]   # Vision from LATAM
    assert d["reroutes"] and d["reroutes"][0]["auto"] is True


def test_reject_needs_a_reason_and_closes_the_request(client, seeded):
    rid = create(client, "OPP-0048")["request_id"]
    act(client, rid, "submit", ETHAN)
    bad = act(client, rid, "reject", persona("dana.whitfield"), expect=400)
    assert bad["code"] == "reason_required"
    d = act(client, rid, "reject", persona("dana.whitfield"), reason="Transfer price not agreed with EMEA")
    assert d["status"] == "REJECTED" and d["column"] == "CLOSED" and d["completed_at"]
    assert [s["status"] for s in d["steps"]] == ["REJECTED", "SKIPPED", "SKIPPED"]
    decision = [t["root"] for t in d["threads"] if t["root"]["kind"] == "DECISION"]
    assert decision and "Transfer price" in decision[0]["body"] and decision[0]["stage"] == "FINANCE"
    assert seeded.one("SELECT count(*) FROM {s}.notification WHERE kind = 'REJECTED' AND request_id = %s", (rid,)) == 1
    again = create(client, "OPP-0048")       # the opportunity is free again (partial unique index)
    assert again["opportunity_id"] == "OPP-0048"


def test_cancel_skips_open_steps(client, seeded):
    rid = create(client, "OPP-0047")["request_id"]
    act(client, rid, "submit", ETHAN)
    d = act(client, rid, "cancel", ETHAN, reason="Frankfurt sourced locally")
    assert d["status"] == "CANCELLED" and [s["status"] for s in d["steps"]] == ["SKIPPED"] * 3
    assert any(t["root"]["kind"] == "SYSTEM" and "Cancelled" in t["root"]["body"] for t in d["threads"])


def test_assign_wave_to_active_closed_and_back_to_backlog(client, seeded):
    rid = create(client, "OPP-0055")["request_id"]
    waves = {w["status"]: w["wave_id"] for w in client.get("/api/waves").json()["data"]}
    d = act(client, rid, "assign_wave", ETHAN, wave_id=waves["ACTIVE"])
    assert d["wave_id"] == waves["ACTIVE"]
    closed = act(client, rid, "assign_wave", ETHAN, wave_id=waves["CLOSED"], expect=409)
    assert closed["code"] == "wave_closed"
    unknown = act(client, rid, "assign_wave", ETHAN, wave_id="WAVE-1999-01", expect=400)
    assert unknown["code"] == "invalid_wave"
    assert act(client, rid, "assign_wave", ETHAN, wave_id=None)["wave_id"] is None
    assert act(client, rid, "assign_wave", ETHAN, expect=400)["code"] == "wave_required"


# ---------------------------------------------------------------------------------------------- info request / SLA

def test_request_info_pauses_the_sla_and_provide_info_resumes_it(client, seeded, monkeypatch):
    rid = create(client, "OPP-0028")["request_id"]
    d = act(client, rid, "submit", ETHAN)
    due_before = active(d)["sla_due_at"]
    carlos = persona("carlos.medina")
    d = act(client, rid, "request_info", carlos, body="Which cost centre absorbs the freight? @julia.novak FYI")
    step = active(d)
    assert step["status"] == "INFO_REQUESTED" and step["sla_state"] == "paused"
    q = next(t for t in d["threads"] if t["root"]["kind"] == "QUESTION")
    assert set(q["root"]["mentions"]) == {p("julia.novak"), p("ethan.brooks")} and q["root"]["stage"] == "FINANCE"
    assert seeded.one("SELECT count(*) FROM {s}.notification WHERE kind = 'INFO_REQUESTED' AND recipient_email = %s "
                      "AND request_id = %s", (p("ethan.brooks"), rid)) == 1
    assert "provide_info" in detail(client, rid, persona("julia.novak"))["allowed_actions"]   # mentioned → may answer
    assert act(client, rid, "approve", carlos, expect=409)["code"] == "invalid_transition"   # paused: answer first
    shift_clock(monkeypatch, 5)
    d = act(client, rid, "provide_info", ETHAN, body="Cost centre 4100 (Indianapolis receiving).")
    step = active(d)
    assert step["status"] == "PENDING" and step["sla_state"] in ("ok", "warning")
    from backend.core.jsonutil import parse_ts

    shifted = (parse_ts(step["sla_due_at"]) - parse_ts(due_before)).total_seconds() / 3600
    assert shifted == pytest.approx(5, abs=0.05)                   # the due time moved by the paused time
    q = next(t for t in d["threads"] if t["root"]["kind"] == "QUESTION")
    assert q["root"]["resolved"] and q["replies"][-1]["kind"] == "ANSWER"
    assert seeded.one("SELECT count(*) FROM {s}.notification WHERE kind = 'INFO_PROVIDED' AND request_id = %s", (rid,)) == 1


def test_sla_breach_is_computed_and_swept_once(client, seeded, monkeypatch):
    from backend.domain import notifications

    rid = create(client, "OPP-0039")["request_id"]
    act(client, rid, "submit", ETHAN)
    shift_clock(monkeypatch, 40)
    assert active(detail(client, rid))["sla_state"] == "warning"
    shift_clock(monkeypatch, 10)
    assert active(detail(client, rid))["sla_state"] == "breached"
    assert notifications.sweep_sla_breaches() >= 1
    assert notifications.sweep_sla_breaches() == 0                 # exactly once per step
    assert seeded.one("SELECT count(*) FROM {s}.activity_event WHERE kind = 'sla_breach' AND request_id = %s", (rid,)) == 1


# ---------------------------------------------------------------------------------------------- reroute

def test_reroute_records_event_comment_notification_and_repeated_insight(client, seeded):
    ids = [create(client, opp)["request_id"] for opp in ("OPP-0055", "OPP-0028")]
    for rid in ids:
        act(client, rid, "submit", ETHAN)
    bad = act(client, ids[0], "reroute", persona("carlos.medina"), to_email=p("henrik.olsen"), reason_code="OTHER",
              expect=400)
    assert bad["code"] == "invalid_assignee"                        # inactive person
    for rid in ids:
        d = act(client, rid, "reroute", persona("carlos.medina"), to_email=p("mei.tan"), reason_code="WRONG_REGION",
                reason="APAC-bound neuro moves sit with International Finance")
        step = active(d)
        assert step["assignee"]["email"] == p("mei.tan") and step["assigned_via"] == "reroute"
        assert step["original_assignee_email"] == p("carlos.medina")
        manual = [e for e in d["reroutes"] if not e["auto"]]
        assert manual[-1]["reason_text"].startswith("APAC-bound") and manual[-1]["rule_id"] == "RR-FIN-012"
        assert any(t["root"]["kind"] == "SYSTEM" and "Rerouted" in t["root"]["body"] for t in d["threads"])
    assert seeded.one("SELECT count(*) FROM {s}.notification WHERE kind = 'REROUTED' AND recipient_email = %s",
                      (p("mei.tan"),)) == 2
    ins = client.get("/api/routing/insights").json()["data"]["insights"]
    rep = [i for i in ins if i["insight_id"] == f"REPEATED_REROUTE:RR-FIN-012:{p('mei.tan')}"]
    assert rep and set(rep[0]["affected_open_requests"]) == set(ids)
    assert any(i["insight_id"].startswith("REPEATED_REROUTE:RR-TRD-010:") for i in ins)    # the seeded one


def test_nudge_is_rate_limited(client, seeded):
    rid = create(client, "OPP-0046")["request_id"]
    act(client, rid, "submit", ETHAN)
    d = act(client, rid, "nudge", ETHAN)
    assert "nudge" not in d["allowed_actions"]
    assert act(client, rid, "nudge", ETHAN, expect=409)["code"] == "rate_limited"
    assert seeded.one("SELECT count(*) FROM {s}.notification WHERE kind = 'NUDGE' AND request_id = %s", (rid,)) == 1


# ---------------------------------------------------------------------------------------------- write order

def test_invalid_transitions_are_409(client, seeded):
    rid = create(client, "OPP-0049")["request_id"]
    assert act(client, rid, "approve", SAM, reason="x" * 5, expect=409)["code"] == "invalid_transition"
    assert act(client, rid, "goods_issue", SAM, expect=409)["code"] == "invalid_transition"
    assert act(client, rid, "send_to_sap", ETHAN, expect=409)["code"] == "invalid_transition"
    act(client, rid, "submit", ETHAN)
    assert act(client, rid, "submit", ETHAN, expect=409)["code"] == "invalid_transition"
    assert act(client, rid, "provide_info", ETHAN, body="nothing was asked", expect=409)["code"] == "invalid_transition"


def test_stale_expected_version_is_409(client, seeded):
    rid = create(client, "OPP-0051")["request_id"]
    d = act(client, rid, "submit", ETHAN)
    stale = act(client, rid, "approve", persona("dana.whitfield"), version=d["version"] - 1, expect=409)
    assert stale["code"] == "version_conflict" and stale["current_version"] == d["version"]


def test_wrong_actor_is_403(client, seeded):
    rid = create(client, "OPP-0053")["request_id"]
    act(client, rid, "submit", ETHAN)
    assert act(client, rid, "approve", ETHAN, expect=403)["code"] == "forbidden"            # requester, not assignee
    assert act(client, rid, "approve", persona("marcus.hale"), expect=403)["code"] == "forbidden"
    assert act(client, rid, "submit", persona("chloe.martin"), expect=409)["code"] == "invalid_transition"
    rid2 = create(client, "OPP-0058")["request_id"]
    assert act(client, rid2, "submit", persona("chloe.martin"), expect=403)["code"] == "forbidden"   # not the requester
    assert act(client, rid2, "cancel", as_user(OUTSIDER), reason="not mine", expect=403)["code"] == "forbidden"


def test_validation_comes_first(client, seeded):
    rid = create(client, "OPP-0060")["request_id"]
    r = client.post(f"/api/requests/{rid}/actions", json={"action": "teleport", "expected_version": 1}, headers=ETHAN)
    assert r.status_code == 400 and r.json()["code"] == "invalid_action"
    r = client.post(f"/api/requests/{rid}/actions", json={"action": "submit"}, headers=ETHAN)
    assert r.status_code == 400 and r.json()["code"] == "expected_version_required"
    r = client.post(f"/api/requests/{rid}/actions", json={"action": "reroute", "expected_version": 1,
                                                          "to_email": "nobody", "reason_code": "OTHER"}, headers=ETHAN)
    assert r.status_code == 400
    r = client.post(f"/api/requests/{rid}/actions", content=b"{nope", headers={**ETHAN, "content-type": "application/json"})
    assert r.status_code == 400 and r.json()["code"] == "validation"
    assert client.post("/api/requests/XFER-99999/actions", json={"action": "submit", "expected_version": 1},
                       headers=ETHAN).status_code == 404


def test_override_needs_a_reason_and_is_recorded(client, seeded):
    rid = create(client, "OPP-0062")["request_id"]
    act(client, rid, "submit", ETHAN)
    admin = as_user(DEPLOYER)                      # real admin acting as themselves = coordinator for workflow
    assert "approve" in detail(client, rid, admin)["allowed_actions"]
    assert act(client, rid, "approve", admin, expect=400)["code"] == "reason_required"
    d = act(client, rid, "approve", admin, reason="Marcus is at the plant all week; approved per DoA")
    fin = d["steps"][0]
    assert fin["status"] == "APPROVED" and fin["override"] is True and fin["decided_by"] == DEPLOYER
    assert fin["assignee"]["email"] == p("marcus.hale")
    assert any("on behalf of Marcus Hale (override)" in t["root"]["body"] for t in d["threads"])
    assert seeded.one("SELECT reason FROM {s}.audit_trail WHERE entity_id = %s AND action = 'request.approve'",
                      (rid,)).startswith("Marcus is at the plant")
    # a CoE persona overrides too; a persona never inherits the admin's roles
    d = act(client, rid, "approve", SAM, reason="Trade cleared by phone with Annelies")
    assert d["steps"][1]["override"] is True
    assert act(client, rid, "approve", persona("ethan.brooks"), reason="I am an admin really", expect=403)


def test_idempotent_replay_returns_the_same_body_and_writes_once(client, seeded):
    rid = create(client, "OPP-0064")["request_id"]
    v = detail(client, rid, ETHAN)["version"]
    first = act(client, rid, "submit", ETHAN, version=v, key="k-submit-1")
    again = act(client, rid, "submit", ETHAN, version=v, key="k-submit-1")
    assert again == first
    assert len(events(seeded, rid, "submit")) == 1 and detail(client, rid)["version"] == v + 1
    assert seeded.one("SELECT count(*) FROM {s}.approval_step WHERE request_id = %s", (rid,)) == 3
    other = act(client, rid, "nudge", ETHAN, version=v + 1, key="k-submit-1", expect=409)
    assert other["code"] == "duplicate"                              # same key, different action
    c1 = client.post(f"/api/requests/{rid}/comments", json={"body": "Dock slot booked"}, headers={**ETHAN, "Idempotency-Key": "c-1"})
    c2 = client.post(f"/api/requests/{rid}/comments", json={"body": "Dock slot booked"}, headers={**ETHAN, "Idempotency-Key": "c-1"})
    assert c1.status_code == c2.status_code == 201 and c1.json() == c2.json()
    assert seeded.one("SELECT count(*) FROM {s}.comment WHERE request_id = %s AND body = 'Dock slot booked'", (rid,)) == 1
    k = {**ETHAN, "Idempotency-Key": "abc:submit"}
    body = {"opportunity_id": "OPP-0065", "justification": "x", "priority": "LOW", "submit": True}
    r1, r2 = client.post("/api/requests", json=body, headers=k), client.post("/api/requests", json=body, headers=k)
    assert r1.status_code == r2.status_code == 201 and r1.json()["request_id"] == r2.json()["request_id"]


def test_duplicate_opportunity_is_409_with_the_existing_id(client, seeded):
    first = create(client, "OPP-0061")
    r = client.post("/api/requests", json={"opportunity_id": "OPP-0061", "justification": "again", "priority": "LOW"},
                    headers=ETHAN)
    assert r.status_code == 409 and r.json()["code"] == "duplicate"
    assert r.json()["request_id"] == first["request_id"] and first["request_id"] in r.json()["detail"]
    seeded_live = client.post("/api/requests", json={"opportunity_id": "OPP-0001", "justification": "x",
                                                     "priority": "LOW"}, headers=ETHAN)
    assert seeded_live.status_code == 409


def test_create_validation(client, seeded):
    bad = [({"justification": "x", "priority": "LOW"}, "manual_fields_required"),
           ({"opportunity_id": "OPP-9999", "justification": "x", "priority": "LOW"}, "unknown_opportunity"),
           ({"opportunity_id": "OPP-0059", "justification": "x", "priority": "URGENT"}, "invalid_priority"),
           ({"opportunity_id": "OPP-0059", "priority": "LOW"}, "justification_required"),
           ({"opportunity_id": "OPP-0059", "justification": "x", "priority": "LOW", "quantity": 10_000}, "quantity_too_high"),
           ({"sku": "NOPE-1", "source_location": "US-MEM", "dest_location": "NL-VNL", "quantity": 3,
             "justification": "x", "priority": "LOW"}, "unknown_sku")]
    for body, code in bad:
        r = client.post("/api/requests", json=body, headers=ETHAN)
        assert r.status_code == 400 and r.json()["code"] == code, (body, r.text)
    outsider = client.post("/api/requests", json={"opportunity_id": "OPP-0059", "justification": "x", "priority": "LOW"},
                           headers=as_user(OUTSIDER))
    assert outsider.status_code == 403 and outsider.json()["code"] == "not_in_directory"
    part = client.post("/api/requests", json={"opportunity_id": "OPP-0059", "justification": "x", "priority": "LOW",
                                              "quantity": 100}, headers=ETHAN).json()
    opp = part["opportunity"]
    assert part["quantity"] == 100 and part["value_usd"] == pytest.approx(opp["value_usd"] * 100 / opp["transferable_units"], abs=0.02)


def test_edit_draft_reprices_and_only_drafts_are_editable(client, seeded):
    d = create(client, "OPP-0063")
    r = client.patch(f"/api/requests/{d['request_id']}", json={"expected_version": 1, "quantity": 112, "priority": "LOW"},
                     headers=ETHAN)
    assert r.status_code == 200, r.text
    e = r.json()
    assert e["quantity"] == 112 and e["priority"] == "LOW" and e["version"] == 2
    assert e["value_usd"] == pytest.approx(d["value_usd"] / 2, abs=0.05)
    assert client.patch(f"/api/requests/{d['request_id']}", json={"expected_version": 1, "title": "x"},
                        headers=ETHAN).status_code == 409
    act(client, d["request_id"], "submit", ETHAN)
    r = client.patch(f"/api/requests/{d['request_id']}", json={"expected_version": 3, "title": "late"}, headers=ETHAN)
    assert r.status_code == 409 and r.json()["code"] == "invalid_transition"


# ---------------------------------------------------------------------------------------------- store outage + kiosk

def test_writes_answer_503_when_the_store_is_down(client, seeded):
    seeded.outage(True)
    r = client.post("/api/requests/XFER-10001/actions", json={"action": "nudge", "expected_version": 1}, headers=ETHAN)
    assert r.status_code == 503 and r.json()["code"] == "store_unavailable"
    r = client.post("/api/requests/XFER-10001/comments", json={"body": "hello"}, headers=ETHAN)
    assert r.status_code == 503
    seeded.outage(False)


def test_kiosk_mode_answers_503_and_hides_actions(client, seeded, monkeypatch):
    from backend.core import config

    monkeypatch.setenv("EIT_ALLOW_MUTATIONS", "false")
    config.reset_settings()
    rid = client.get("/api/requests?status=DRAFT").json()["data"][0]["request_id"]
    r = client.post(f"/api/requests/{rid}/actions", json={"action": "submit", "expected_version": 1}, headers=ETHAN)
    assert r.status_code == 503 and r.json()["code"] == "kiosk"
    assert client.post("/api/requests", json={"opportunity_id": "OPP-0059", "justification": "x", "priority": "LOW"},
                       headers=ETHAN).status_code == 503
    assert client.post(f"/api/requests/{rid}/comments", json={"body": "hi"}, headers=ETHAN).json()["code"] == "kiosk"
    assert detail(client, rid, ETHAN)["allowed_actions"] == []
    assert client.get("/api/me").json()["kiosk"] is True


# ---------------------------------------------------------------------------------------------- database guards

def test_database_guards_hold(client, seeded):
    s = seeded.app_schema
    with pytest.raises(psycopg.errors.InsufficientPrivilege):        # append-only rule history
        seeded.query("UPDATE {s}.routing_rule_version SET reason = 'edited' WHERE rule_id = 'RR-FIN-001'")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        seeded.query("DELETE FROM {s}.routing_rule_version WHERE rule_id = 'RR-FIN-001'")
    rid = seeded.one("SELECT request_id FROM {s}.approval_step WHERE status = 'PENDING' LIMIT 1")
    with pytest.raises(psycopg.errors.UniqueViolation):              # one active step per request
        seeded.query("UPDATE {s}.approval_step SET status = 'PENDING', activated_at = now(), sla_due_at = now() "
                     "WHERE request_id = %s AND status = 'WAITING'", (rid,))
    with pytest.raises(psycopg.errors.UniqueViolation):              # one ACTIVE wave
        seeded.query("UPDATE {s}.transfer_wave SET status = 'ACTIVE' WHERE status = 'PLANNED'")
    with pytest.raises(psycopg.errors.UniqueViolation):              # one live request per opportunity
        seeded.query("UPDATE {s}.transfer_request SET opportunity_id = 'OPP-0001' WHERE opportunity_id = 'OPP-0003'")
    with pytest.raises(psycopg.errors.CheckViolation):
        seeded.query("UPDATE {s}.transfer_request SET quantity = 0 WHERE opportunity_id = 'OPP-0003'")
    assert s.startswith("eit_t_")
