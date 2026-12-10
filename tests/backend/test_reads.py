"""Reads never 5xx: Lakebase → warehouse → snapshot for gold, the labelled synthetic view for workflow data; unknown
ids are 404; act-as rules; response key sets equal the TypeScript interfaces in frontend/src/lib/types.ts."""
from __future__ import annotations

import re
from pathlib import Path

import pytest
from conftest import BOOT, DEPLOYER, OUTSIDER, ROOT, as_user, needs_pg, p, persona

TYPES = (ROOT / "frontend" / "src" / "lib" / "types.ts").read_text(encoding="utf-8")


# ---------------------------------------------------------------------------------------------- types.ts parser

def _block(name: str) -> tuple[str, list[str]]:
    """Body of ``export interface Name [extends A] { … }`` or ``export type Name = A & { … }`` + parents."""
    m = re.search(rf"export\s+interface\s+{name}\b(?:\s+extends\s+([\w\s,]+))?\s*\{{", TYPES)
    parents: list[str] = []
    if m:
        parents = [x.strip() for x in (m.group(1) or "").split(",") if x.strip()]
    else:
        m = re.search(rf"export\s+type\s+{name}\s*=\s*([\w\s&]*?)\{{", TYPES)
        assert m, f"{name} not found in types.ts"
        parents = [x.strip() for x in m.group(1).split("&") if x.strip()]
    i, depth = m.end(), 1
    start = i
    while depth:
        ch = TYPES[i]
        depth += ch == "{"
        depth -= ch == "}"
        i += 1
    return TYPES[start:i - 1], parents


def ts_keys(name: str) -> set[str]:
    body, parents = _block(name)
    body = re.sub(r"/\*.*?\*/", "", body, flags=re.S)
    body = re.sub(r"//[^\n]*", "", body)
    keys: set[str] = set()
    depth, cur = 0, ""
    for ch in body:
        if ch in "{([<":
            depth += 1
        elif ch in "})]>":
            depth -= 1
        if depth == 0 and ch in ";\n":
            m = re.match(r"\s*(\w+)\??\s*:", cur)
            if m:
                keys.add(m.group(1))
            cur = ""
        else:
            cur += ch
    m = re.match(r"\s*(\w+)\??\s*:", cur)
    if m:
        keys.add(m.group(1))
    for parent in parents:
        keys |= ts_keys(parent)
    return keys


def inline_keys(name: str, prop: str) -> set[str]:
    """Keys of an inline object type ``prop: { … }`` inside interface ``name``."""
    body, _ = _block(name)
    m = re.search(rf"\b{prop}\s*:\s*\{{", body)
    assert m, (name, prop)
    i, depth = m.end(), 1
    start = i
    while depth:
        depth += body[i] == "{"
        depth -= body[i] == "}"
        i += 1
    return {k for k in re.findall(r"(\w+)\??\s*:", body[start:i - 1])}


def test_types_parser_reads_the_contract():
    assert {"stages_done", "days_in_column", "request_id", "sla_state"} <= ts_keys("BoardCard")
    assert "allowed_actions" in ts_keys("RequestDetail") and "comment_count" in ts_keys("RequestDetail")
    assert "can_coordinate" in ts_keys("Me")
    assert inline_keys("Overview", "kpis") >= {"open_requests", "sla_breaches"}


# ---------------------------------------------------------------------------------------------- store down → synthetic

def test_workflow_reads_degrade_to_the_labelled_synthetic_view(client):
    for path in ("/api/board", "/api/overview", "/api/opportunities", "/api/requests", "/api/inbox", "/api/waves",
                 "/api/routing/rules", "/api/routing/insights", "/api/notifications", "/api/people", "/api/reference",
                 "/api/excess", "/api/lanes", "/api/baseline", "/api/data-model"):
        r = client.get(path, headers=persona("ethan.brooks"))
        assert r.status_code == 200, (path, r.text)
        body = r.json()
        assert body["source"] == "synthetic" and body["degraded_reason"], path
        assert body["data"], path
    board = client.get("/api/board").json()["data"]
    assert sum(c["count"] for c in board["columns"]) == 38
    rid = board["columns"][1]["cards"][0]["request_id"]
    d = client.get(f"/api/requests/{rid}").json()
    assert d["source"] == "synthetic" and d["data"]["allowed_actions"] == []         # read-only view
    opp = client.get("/api/opportunities?limit=500").json()["data"]
    assert opp["totals"]["count"] == 65 and len(opp["rows"]) == 65
    linked = [r for r in opp["rows"] if r["request_id"]]
    assert len(linked) == 33 and all(r["request_status"] for r in linked)        # 36 seeded − 2 rejected − 1 cancelled
    assert all("target_dos_days" in r for r in opp["rows"])
    assert client.get("/api/excess?limit=1000").status_code == 200
    ex = client.get("/api/excess?q=vis-io&limit=25").json()["data"]["rows"]
    assert ex and all("vis-io" in r["sku"].lower() for r in ex)
    ev = client.get("/api/events").json()
    assert len(ev["events"]) == 20 and ev["cursor"] == ev["events"][-1]["event_id"] and ev["degraded_reason"]
    assert client.get(f"/api/events?since={ev['cursor']}").json()["events"] == []


def test_writes_fail_loudly_when_reads_are_synthetic(client):
    r = client.post("/api/requests", json={"opportunity_id": "OPP-0059", "justification": "x", "priority": "LOW"},
                    headers=persona("ethan.brooks"))
    assert r.status_code == 503
    assert client.post("/api/requests/XFER-10001/actions", json={"action": "nudge", "expected_version": 1},
                       headers=persona("ethan.brooks")).status_code == 503


def test_unknown_ids_are_404(client):
    assert client.get("/api/requests/XFER-99999").status_code == 404
    assert client.get("/api/requests/XFER-99999").json()["code"] == "not_found"
    assert client.get("/api/waves/WAVE-1999-01").status_code == 404
    assert client.get("/api/routing/rules/RR-FIN-999/history").status_code == 404
    assert client.post("/api/requests/XFER-99999/presence").status_code == 404
    assert client.post("/api/requests/XFER-99999/brief").status_code == 404
    assert client.get("/api/nothing-here").status_code == 404


def test_an_unexpected_crash_on_a_get_is_a_200_envelope(client, monkeypatch):
    from backend.domain import analytics

    def boom(*a, **k):
        raise RuntimeError("bad row")

    monkeypatch.setattr(analytics, "board_view", boom)
    r = client.get("/api/board")
    assert r.status_code == 200 and r.json()["source"] == "synthetic" and r.json()["data"] == {"columns": [],
                                                                                                 "totals": {"count": 0,
                                                                                                            "value_usd": 0}}


# ---------------------------------------------------------------------------------------------- gold tiers

def test_gold_tiers_fall_through_to_the_snapshot_with_reasons(client):
    body = client.get("/api/lanes").json()
    assert body["source"] == "synthetic" and len(body["data"]) == 11
    assert "lakebase" in body["degraded_reason"] and "warehouse" in body["degraded_reason"]
    assert body["as_of"] == "2026-12-07"


def test_warehouse_tier_answers_when_lakebase_is_down(client, monkeypatch):
    from backend.core import warehouse
    from backend.core.reader import snapshot_rows

    rows = snapshot_rows("gold_lane_summary")
    seen = []

    def wh(sql, params=None, timeout_s=50):
        seen.append(sql)
        return [dict(r) for r in rows]

    monkeypatch.setattr(warehouse, "query", wh)
    body = client.get("/api/lanes").json()
    assert body["source"] == "warehouse" and len(body["data"]) == 11
    assert "`test_catalog`.`excess_inventory`.`gold_lane_summary`" in seen[0]


@needs_pg
def test_lakebase_serving_tier_answers_first(client, lakebase_pg):
    lakebase_pg.query("CREATE SCHEMA IF NOT EXISTS excess_inventory_serving")
    lakebase_pg.query("DROP TABLE IF EXISTS excess_inventory_serving.gold_lane_summary")
    lakebase_pg.query("CREATE TABLE excess_inventory_serving.gold_lane_summary (lane text primary key, source_region text, "
                      "dest_region text, opportunities int, value_usd double precision, net_benefit_usd double precision, "
                      "lead_time_days int)")
    lakebase_pg.query("INSERT INTO excess_inventory_serving.gold_lane_summary VALUES ('NA→EMEA', 'NA', 'EMEA', 3, 10.5, 4.25, 12)")
    try:
        body = client.get("/api/lanes").json()
        assert body["source"] == "lakebase" and body["degraded_reason"] is None
        assert body["data"] == [{"lane": "NA→EMEA", "source_region": "NA", "dest_region": "EMEA", "opportunities": 3,
                                 "value_usd": 10.5, "net_benefit_usd": 4.25, "lead_time_days": 12}]
        missing = client.get("/api/baseline").json()                 # synced table not there yet → falls through
        assert missing["source"] == "synthetic" and "42P01" in missing["degraded_reason"]
    finally:
        lakebase_pg.query("DROP SCHEMA excess_inventory_serving CASCADE")


def test_force_tier_pins_the_snapshot(client, monkeypatch):
    from backend.core import config

    monkeypatch.setenv("EIT_FORCE_TIER", "synthetic")
    config.reset_settings()
    body = client.get("/api/lanes").json()
    assert body["source"] == "synthetic" and "pinned" in body["degraded_reason"]


# ---------------------------------------------------------------------------------------------- identity / act-as

def test_act_as_is_honoured_for_active_directory_people(client):
    me = client.get("/api/me", headers=persona("sofia.marchetti")).json()
    assert me["email"] == p("sofia.marchetti") and me["real_email"] == DEPLOYER
    assert me["acting_as"]["email"] == p("sofia.marchetti") and me["person"]["function"] == "FINANCE"
    assert me["roles"] == ["admin"] and me["is_admin"] is True       # roles are the REAL user's
    assert me["can_coordinate"] is False                             # personas never inherit them
    coe = client.get("/api/me", headers=persona("sam.okafor")).json()
    assert coe["can_coordinate"] is True
    self_ = client.get("/api/me", headers=as_user(DEPLOYER)).json()
    assert self_["acting_as"] is None and self_["can_coordinate"] is True and self_["email"] == DEPLOYER


def test_act_as_is_ignored_for_inactive_unknown_or_when_switched_off(client, monkeypatch):
    from backend.core import config

    for target in (p("henrik.olsen"), "ghost@halcyon-medtech.example", "not-an-email"):
        me = client.get("/api/me", headers=as_user(DEPLOYER, target)).json()
        assert me["email"] == DEPLOYER and me["acting_as"] is None, target
    monkeypatch.setenv("EIT_DEMO_PERSONAS", "false")
    config.reset_settings()
    me = client.get("/api/me", headers=persona("sofia.marchetti")).json()
    assert me["email"] == DEPLOYER and me["demo_personas"] is False


def test_identity_without_headers_is_the_local_user_and_anonymous_on_apps(client, monkeypatch):
    from backend.core import config

    assert client.get("/api/me").json()["real_email"] == DEPLOYER
    monkeypatch.setenv("DATABRICKS_APP_NAME", "eit-test")
    config.reset_settings()
    anon = client.get("/api/me").json()
    assert anon["email"] == "anonymous@unknown" and anon["roles"] == [] and anon["can_coordinate"] is False


@needs_pg
def test_act_as_uses_the_live_directory_and_falls_back_to_the_seed(client, seeded):
    seeded.query("UPDATE {s}.person SET active = false WHERE email = %s", (p("nina.patel"),))
    from backend.core.identity import invalidate_directory

    invalidate_directory()
    assert client.get("/api/me", headers=persona("nina.patel")).json()["acting_as"] is None
    seeded.outage(True)                                    # store down → the seed directory (Nina active there)
    assert client.get("/api/me", headers=persona("nina.patel")).json()["acting_as"]["email"] == p("nina.patel")
    seeded.outage(False)


# ---------------------------------------------------------------------------------------------- key sets vs types.ts

@needs_pg
def test_response_key_sets_match_types_ts(client, seeded):
    me = client.get("/api/me", headers=persona("ethan.brooks")).json()
    assert set(me) == ts_keys("Me")
    assert set(me["person"]) == ts_keys("Person")
    board = client.get("/api/board").json()["data"]
    assert set(board) == ts_keys("Board")
    assert set(board["columns"][0]) == ts_keys("BoardColumn")
    card = next(c for col in board["columns"] for c in col["cards"])
    assert set(card) == ts_keys("BoardCard")
    assert set(card["requester"]) == ts_keys("PersonRef")
    rid = next(c["request_id"] for col in board["columns"] if col["id"] == "TRADE" for c in col["cards"]
               if c["sla_state"] == "paused")
    d = client.get(f"/api/requests/{rid}").json()["data"]
    assert set(d) == ts_keys("RequestDetail")
    assert set(d["steps"][0]) == ts_keys("ApprovalStep")
    assert set(d["threads"][0]) == ts_keys("Thread") and set(d["threads"][0]["root"]) == ts_keys("Comment")
    assert set(d["activity"][0]) == ts_keys("ActivityEvent")
    assert set(d["opportunity"]) == ts_keys("Opportunity")
    rr = client.get(f"/api/requests/{find_rerouted(client)}").json()["data"]
    assert set(rr["reroutes"][0]) == ts_keys("RerouteEvent")
    sap = next(c["request_id"] for col in board["columns"] if col["id"] == "EXECUTION" for c in col["cards"])
    assert set(client.get(f"/api/requests/{sap}").json()["data"]["sap_order"]) == ts_keys("SapOrder")
    ov = client.get("/api/overview").json()["data"]
    assert set(ov) == ts_keys("Overview") and set(ov["kpis"]) == inline_keys("Overview", "kpis")
    assert set(ov["funnel"][0]) == inline_keys("Overview", "funnel")
    assert set(ov["stage_aging"][0]) == inline_keys("Overview", "stage_aging")
    assert set(ov["cycle_trend"][0]) == inline_keys("Overview", "cycle_trend")
    assert set(ov["lanes"][0]) == ts_keys("Lane")
    waves = client.get("/api/waves").json()["data"]
    assert set(waves[0]) == ts_keys("WaveSummary")
    wd = client.get(f"/api/waves/{waves[0]['wave_id']}").json()["data"]
    assert set(wd) == ts_keys("WaveDetail") and set(wd["wave"]) == ts_keys("WaveSummary")
    assert set(wd["burndown"][0]) == inline_keys("WaveDetail", "burndown")
    assert set(wd["velocity"][0]) == inline_keys("WaveDetail", "velocity")
    rules = client.get("/api/routing/rules").json()["data"]
    assert set(rules) == ts_keys("RoutingRulesPayload")
    assert set(rules["rules"][0]) == ts_keys("RoutingRule")
    assert set(rules["coverage"]["FINANCE"][0]) == ts_keys("CoverageCell")
    hist = client.get("/api/routing/rules/RR-FIN-010/history").json()["data"]
    assert set(hist[0]) == ts_keys("RuleVersion")
    ins = client.get("/api/routing/insights").json()["data"]
    assert set(ins) == ts_keys("RoutingInsightsPayload")
    assert all(set(i) == ts_keys("Insight") for i in ins["insights"])
    inbox = client.get("/api/inbox", headers=persona("sofia.marchetti")).json()["data"]
    assert set(inbox) == ts_keys("Inbox") and set(inbox["approvals"][0]) == ts_keys("InboxItem")
    assert set(inbox["counts"]) == inline_keys("Inbox", "counts")
    notes = client.get("/api/notifications", headers=persona("ethan.brooks")).json()["data"]
    assert set(notes["items"][0]) == ts_keys("Notification")
    ref = client.get("/api/reference").json()["data"]
    assert set(ref) == ts_keys("Reference") and set(ref["stages"][0]) == ts_keys("StageInfo")
    assert set(ref["locations"][0]) == ts_keys("LocationRef")
    base = client.get("/api/baseline").json()["data"]
    assert set(base) == ts_keys("Baseline") and set(base["monthly"][0]) == ts_keys("CycleMonth")
    assert set(base["causes"][0]) == ts_keys("MisrouteCause") and set(base["summary"]) == inline_keys("Baseline", "summary")
    ex = client.get("/api/excess?limit=1").json()["data"]["rows"][0]
    assert set(ex) == ts_keys("ExcessPosition")
    prev = client.post("/api/routing/preview", json={"franchise": "Vision", "source_region": "NA", "dest_region": "EMEA",
                                                     "value_usd": 0}).json()
    assert set(prev) == ts_keys("RoutePreview") and set(prev["decisions"][0]) == ts_keys("RouteDecision")
    health = client.get("/api/health").json()
    assert set(health) == ts_keys("Health")
    assert set(client.get("/api/access/admins").json()) == ts_keys("AccessList")
    assert set(client.get("/api/access/admins").json()["admins"][0]) == ts_keys("AdminEntry")
    assert set(client.get("/api/platform/resources").json()) == ts_keys("PlatformResources")
    viewers = client.post(f"/api/requests/{rid}/presence", headers=persona("ethan.brooks")).json()["viewers"]
    assert set(viewers[0]) == ts_keys("Viewer")
    br = client.post(f"/api/requests/{rid}/brief").json()
    assert set(br) == ts_keys("Brief")
    dm = client.get("/api/data-model").json()["data"]
    assert set(dm) == ts_keys("DataModelPayload")
    assert ts_keys("DataModelTable") <= set(dm["tables"][0])
    assert ts_keys("DataModelColumn") <= set(dm["tables"][0]["columns"][0])


def find_rerouted(client) -> str:
    for s in client.get("/api/requests?limit=500").json()["data"]:
        d = client.get(f"/api/requests/{s['request_id']}").json()["data"]
        if d["reroutes"]:
            return s["request_id"]
    raise AssertionError("no rerouted request")


# ---------------------------------------------------------------------------------------------- inbox / presence / brief

@needs_pg
def test_inbox_follows_the_acting_identity(client, seeded):
    sofia = client.get("/api/inbox", headers=persona("sofia.marchetti")).json()["data"]
    opps = {i["request"]["opportunity_id"] for i in sofia["approvals"]}
    assert "OPP-0012" in opps
    reason = next(i["reason"] for i in sofia["approvals"] if i["request"]["opportunity_id"] == "OPP-0012")
    assert "Lukas Brenner" in reason and "out of office" in reason
    ethan = client.get("/api/inbox", headers=persona("ethan.brooks")).json()["data"]
    assert [i["request"]["opportunity_id"] for i in ethan["info_requests"]] == ["OPP-0002"]
    assert ethan["counts"]["info_requests"] == 1
    dana = client.get("/api/inbox", headers=persona("dana.whitfield")).json()["data"]
    assert dana["counts"]["breached"] == 1 and dana["approvals"][0]["step"]["sla_state"] == "breached"
    mine = client.get("/api/board?mine=true", headers=persona("dana.whitfield")).json()["data"]
    assert mine["totals"]["count"] >= 1


@needs_pg
def test_presence_tracks_viewers_with_a_ttl(client, seeded, monkeypatch):
    from backend.domain import presence

    rid = client.get("/api/requests?limit=1").json()["data"][0]["request_id"]
    client.post(f"/api/requests/{rid}/presence", headers=persona("ethan.brooks"))
    v = client.post(f"/api/requests/{rid}/presence", headers=persona("sofia.marchetti")).json()["viewers"]
    assert {x["email"] for x in v} == {p("ethan.brooks"), p("sofia.marchetti")}
    real = presence.time.time
    monkeypatch.setattr(presence.time, "time", lambda: real() + 31)
    v = client.post(f"/api/requests/{rid}/presence", headers=persona("nina.patel")).json()["viewers"]
    assert [x["email"] for x in v] == [p("nina.patel")]


@needs_pg
def test_brief_uses_the_llm_and_falls_back_to_rules(client, seeded, workspace, monkeypatch):
    from backend.core import config
    from backend.domain import brief

    rid = next(s["request_id"] for s in client.get("/api/requests?status=IN_REVIEW&limit=200").json()["data"]
               if s["opportunity_id"] == "OPP-0002")
    rules = client.post(f"/api/requests/{rid}/brief").json()
    assert rules["source"] == "rules" and rules["model"] is None
    assert "5A992" in rules["markdown"] and "### Open questions" in rules["markdown"]
    monkeypatch.setenv("EIT_AI_ENABLED", "true")
    config.reset_settings()
    workspace.api_client.llm_reply = {"choices": [{"message": {"content": "### What & why\n- LLM brief"}}]}
    llm = client.post(f"/api/requests/{rid}/brief").json()
    assert llm["source"] == "llm" and llm["model"] == "databricks-claude-sonnet-5" and "LLM brief" in llm["markdown"]
    method, path, body = workspace.api_client.calls[-1]
    assert (method, path) == ("POST", "/serving-endpoints/databricks-claude-sonnet-5/invocations")
    assert body["messages"][0]["role"] == "system" and "OPP-0002" in body["messages"][1]["content"]
    workspace.api_client.llm_reply = RuntimeError("endpoint down")
    assert client.post(f"/api/requests/{rid}/brief").json()["source"] == "rules"
    monkeypatch.setattr(brief, "TIMEOUT_S", 0.05)
    import time as _t

    monkeypatch.setattr(brief, "_call_llm", lambda ep, f: (_t.sleep(0.5), "late")[1])
    assert client.post(f"/api/requests/{rid}/brief").json()["source"] == "rules"
    before = seeded.one("SELECT count(*) FROM {s}.activity_event")
    client.post(f"/api/requests/{rid}/brief")
    assert seeded.one("SELECT count(*) FROM {s}.activity_event") == before          # read-only


def test_admin_endpoints_are_403_for_non_admins(client):
    for path in ("/api/access/admins", "/api/access/workspace-users?q=pl", "/api/audit"):
        r = client.get(path, headers=as_user(OUTSIDER))
        assert r.status_code == 403 and r.json()["code"] == "forbidden", path
        r = client.get(path, headers=as_user(OUTSIDER, p("sam.okafor")))
        assert r.status_code == 403, path                        # a CoE persona is not an admin
    assert client.get("/api/access/admins", headers=persona("ethan.brooks")).status_code == 200   # real admin as persona
    assert client.get("/api/access/admins", headers=as_user(BOOT)).status_code == 200
