"""Governance: rule administration + insights, access delegation, reset demo, people, waves, the data-model payload,
Where-it-runs, health, and shipped-file hygiene."""
from __future__ import annotations

from pathlib import Path

import pytest
from conftest import BOOT, DEPLOYER, OUTSIDER, ROOT, as_user, needs_pg, p, persona

ADMIN = as_user(DEPLOYER)


# ---------------------------------------------------------------------------------------------- routing rules

@needs_pg
def test_apply_insight_bumps_the_rule_version_and_writes_history(client, seeded):
    ins = client.get("/api/routing/insights").json()["data"]["insights"]
    inactive = next(i for i in ins if i["insight_id"] == "INACTIVE_APPROVER:RR-FIN-010")
    assert client.post("/api/routing/insights/apply", json={"insight_id": inactive["insight_id"]},
                       headers=ADMIN).json()["code"] == "reason_required"
    assert client.post("/api/routing/insights/apply", json={"insight_id": inactive["insight_id"], "reason": "Henrik left"},
                       headers=persona("ethan.brooks", real=OUTSIDER)).status_code == 403
    r = client.post("/api/routing/insights/apply", json={"insight_id": inactive["insight_id"],
                                                          "reason": "Henrik moved to Treasury"}, headers=ADMIN)
    assert r.status_code == 200, r.text
    applied = r.json()["applied"]
    assert applied["approver_email"] == p("priya.raman") and applied["version"] == 2 and applied["flags"] == []
    hist = client.get("/api/routing/rules/RR-FIN-010/history").json()["data"]
    assert [h["version"] for h in hist] == [2, 1] and "Henrik moved" in hist[0]["reason"]
    assert hist[0]["snapshot"]["approver_email"] == p("priya.raman") and hist[0]["changed_by"] == DEPLOYER
    assert seeded.one("SELECT count(*) FROM {s}.audit_trail WHERE entity_id = 'RR-FIN-010' AND action = 'rule.update'") == 1
    again = client.post("/api/routing/insights/apply", json={"insight_id": inactive["insight_id"], "reason": "twice"},
                        headers=ADMIN)
    assert again.status_code == 409 and again.json()["code"] == "insight_stale"
    ooo = next(i for i in ins if i["kind"] == "OUT_OF_OFFICE")
    assert client.post("/api/routing/insights/apply", json={"insight_id": ooo["insight_id"], "reason": "x" * 5},
                       headers=ADMIN).json()["code"] == "insight_not_actionable"


@needs_pg
def test_gap_and_ambiguity_insights_change_routing(client, seeded):
    gap = client.post("/api/routing/insights/apply", json={"insight_id": "ROUTING_GAP:FINANCE:Vision:LATAM",
                                                            "reason": "Aisha owns Vision globally"},
                      headers=persona("sam.okafor"))                    # a CoE persona may govern rules
    assert gap.status_code == 200, gap.text
    assert gap.json()["applied"]["rule_id"] == "RR-FIN-021" and gap.json()["applied"]["version"] == 1
    prev = client.post("/api/routing/preview", json={"franchise": "Vision", "source_region": "LATAM", "dest_region": "NA",
                                                     "value_usd": 12000}).json()
    assert prev["source"] == "lakebase" and prev["decisions"][0]["assignee_email"] == p("aisha.bello")
    amb = client.post("/api/routing/insights/apply", json={"insight_id": "AMBIGUOUS_RULES:RR-IBP-005+RR-IBP-006",
                                                            "reason": "Surgery EMEA allocation is Nina's"}, headers=ADMIN)
    assert amb.json()["applied"]["active"] is False
    prev = client.post("/api/routing/preview", json={"franchise": "Surgery", "source_region": "NA", "dest_region": "EMEA",
                                                     "value_usd": 100000}).json()
    assert prev["decisions"][2]["assignee_email"] == p("nina.patel") and prev["decisions"][2]["warnings"] == []
    rep = client.post("/api/routing/insights/apply",
                      json={"insight_id": f"REPEATED_REROUTE:RR-TRD-010:{p('annelies.devries')}", "reason": "pattern"},
                      headers=ADMIN)
    assert rep.json()["applied"]["approver_email"] == p("annelies.devries")
    kinds = {i["kind"] for i in client.get("/api/routing/insights").json()["data"]["insights"]}
    assert kinds == {"INACTIVE_APPROVER", "OUT_OF_OFFICE"}


@needs_pg
def test_rule_create_and_update_are_versioned_with_reasons(client, seeded):
    body = {"stage": "TRADE", "franchise": "Neurovascular", "source_region": "*", "dest_region": "APAC",
            "approver_email": p("kenji.watanabe"), "priority": 90, "notes": "Neuro APAC imports", "reason": "New lane"}
    created = client.post("/api/routing/rules", json=body, headers=ADMIN)
    assert created.status_code == 201, created.text
    rule = created.json()
    assert rule["rule_id"] == "RR-TRD-011" and rule["version"] == 1 and rule["sla_hours"] == 48
    dup = client.post("/api/routing/rules", json={**body, "rule_id": "RR-TRD-011"}, headers=ADMIN)
    assert dup.status_code == 409 and dup.json()["code"] == "duplicate"
    mine = client.post("/api/routing/rules", json={**body, "rule_id": "RR-TRD-077", "dest_region": "LATAM"}, headers=ADMIN)
    assert mine.status_code == 201 and mine.json()["rule_id"] == "RR-TRD-077"
    for bad, code in (({**body, "reason": ""}, "reason_required"), ({**body, "stage": "LEGAL"}, None),
                      ({**body, "rule_id": "XX-1"}, None), ({**body, "approver_email": "nobody@nowhere.example"}, "unknown_person"),
                      ({**body, "approver_email": p("henrik.olsen")}, "inactive_person")):
        r = client.post("/api/routing/rules", json=bad, headers=ADMIN)
        assert r.status_code == 400, (bad, r.text)
        if code:
            assert r.json()["code"] == code
    assert client.post("/api/routing/rules", json=body, headers=persona("ethan.brooks", real=OUTSIDER)).status_code == 403
    full = {k: rule[k] for k in ("stage", "franchise", "source_region", "dest_region", "min_value_usd", "max_value_usd",
                                 "approver_email", "backup_email", "sla_hours", "priority", "active", "notes")}
    upd = client.put(f"/api/routing/rules/{rule['rule_id']}", json={**full, "sla_hours": 24, "expected_version": 1,
                                                                     "reason": "Faster SLA"}, headers=ADMIN)
    assert upd.status_code == 200 and upd.json()["version"] == 2 and upd.json()["sla_hours"] == 24
    stale = client.put(f"/api/routing/rules/{rule['rule_id']}", json={**full, "expected_version": 1, "reason": "again"},
                       headers=ADMIN)
    assert stale.status_code == 409 and stale.json()["code"] == "version_conflict"
    assert client.put("/api/routing/rules/RR-TRD-999", json={**full, "expected_version": 1, "reason": "x" * 4},
                      headers=ADMIN).status_code == 404
    rules = client.get("/api/routing/rules?stage=TRADE").json()["data"]["rules"]
    assert {r["stage"] for r in rules} == {"TRADE"} and rules[0]["rule_id"] == "RR-TRD-010"     # priority order


# ---------------------------------------------------------------------------------------------- access

@needs_pg
def test_grant_and_revoke_with_guards(client, seeded):
    grant = {"email": "Planner.One@Example.com", "role": "coordinator", "reason": "CoE backup"}
    assert client.post("/api/access/roles", json=grant, headers=as_user(OUTSIDER)).status_code == 403
    assert client.post("/api/access/roles", json={**grant, "reason": ""}, headers=ADMIN).status_code == 400
    assert client.post("/api/access/roles", json={**grant, "role": "root"}, headers=ADMIN).status_code == 400
    r = client.post("/api/access/roles", json=grant, headers=ADMIN)
    assert r.status_code == 201 and r.json()["email"] == "planner.one@example.com" and "warning" not in r.json()
    assert client.post("/api/access/roles", json=grant, headers=ADMIN).json()["code"] == "already_granted"
    ext = client.post("/api/access/roles", json={"email": "qa@partner.example", "role": "admin", "reason": "external"},
                      headers=ADMIN).json()
    assert "not a workspace user yet" in ext["warning"]
    lst = client.get("/api/access/admins", headers=ADMIN).json()
    assert [a["source"] for a in lst["admins"]][:2] == ["deployer", "bootstrap"] and lst["store"]["ok"] is True
    assert {c["email"] for c in lst["coordinators"]} == {"planner.one@example.com"}
    assert all(a["removable"] is False for a in lst["admins"] if a["source"] != "granted")
    dep = client.post("/api/access/roles/revoke", json={"email": DEPLOYER, "role": "admin", "reason": "try"}, headers=ADMIN)
    assert dep.status_code == 409 and dep.json()["code"] == "not_revocable"
    boot = client.post("/api/access/roles/revoke", json={"email": BOOT, "role": "admin", "reason": "try"}, headers=ADMIN)
    assert boot.status_code == 409
    ok = client.post("/api/access/roles/revoke", json={"email": "planner.one@example.com", "role": "coordinator",
                                                       "reason": "moved on"}, headers=ADMIN)
    assert ok.status_code == 200
    assert client.post("/api/access/roles/revoke", json={"email": "planner.one@example.com", "role": "coordinator",
                                                         "reason": "again"}, headers=ADMIN).status_code == 404
    # coordinator role → workflow coordinator (acting as self) and audit access
    client.post("/api/access/roles", json={"email": "planner.one@example.com", "role": "coordinator", "reason": "back"},
                headers=ADMIN)
    me = client.get("/api/me", headers=as_user("planner.one@example.com")).json()
    assert me["is_coordinator"] and me["can_coordinate"] and not me["is_admin"]
    assert client.get("/api/audit?limit=5", headers=as_user("planner.one@example.com")).json()["source"] == "lakebase"


@needs_pg
def test_last_admin_cannot_be_removed(client, seeded, monkeypatch):
    from backend.core import config

    monkeypatch.setenv("EIT_PLATFORM_ADMINS", "none")
    config.reset_settings()
    seeded.query("INSERT INTO {s}.app_role (email, role, granted_by, reason) VALUES ('only@example.com', 'admin', 'x', 'y')")
    r = client.post("/api/access/roles/revoke", json={"email": "only@example.com", "role": "admin", "reason": "oops"},
                    headers=as_user("only@example.com"))
    assert r.status_code == 409 and r.json()["code"] == "last_admin"


def test_access_degrades_and_the_picker_never_fails(client, workspace):
    lst = client.get("/api/access/admins", headers=ADMIN).json()
    assert lst["store"]["ok"] is False and [a["email"] for a in lst["admins"]] == [DEPLOYER, BOOT]
    assert client.post("/api/access/roles", json={"email": "a@b.example", "role": "admin", "reason": "x" * 3},
                       headers=ADMIN).status_code == 503
    users = client.get("/api/access/workspace-users?q=planner", headers=ADMIN).json()
    assert users == {"users": [{"email": "planner.one@example.com", "display_name": "Planner One"}], "source": "scim",
                     "reason": None}
    short = client.get("/api/access/workspace-users?q=p", headers=ADMIN).json()
    assert short["users"] == [] and short["source"] == "none" and short["reason"]

    def broken(*a, **k):
        raise RuntimeError("scim down")

    monkeypatch_users = workspace.users
    workspace.users = type("U", (), {"list": broken})()
    try:
        down = client.get("/api/access/workspace-users?q=someone@partner.example", headers=ADMIN).json()
        assert down["source"] == "none" and down["users"] == [{"email": "someone@partner.example", "display_name": None}]
    finally:
        workspace.users = monkeypatch_users


# ---------------------------------------------------------------------------------------------- reset demo

@needs_pg
def test_reset_demo_reseeds_only_demo_data(client, seeded):
    rid = client.post("/api/requests", json={"opportunity_id": "OPP-0059", "justification": "x", "priority": "LOW"},
                      headers=persona("ethan.brooks")).json()["request_id"]
    client.post("/api/access/roles", json={"email": "keeper@example.com", "role": "coordinator", "reason": "keep me"},
                headers=ADMIN)
    audit_before = seeded.one("SELECT count(*) FROM {s}.audit_trail")
    max_event = seeded.one("SELECT max(event_id) FROM {s}.activity_event")
    assert client.post("/api/admin/reset-demo", json={"reason": "fresh demo"}, headers=as_user(OUTSIDER)).status_code == 403
    assert client.post("/api/admin/reset-demo", json={}, headers=ADMIN).status_code == 400
    r = client.post("/api/admin/reset-demo", json={"reason": "fresh demo for the 2 pm session"},
                    headers=persona("ethan.brooks"))         # an admin acting as a persona keeps admin endpoints
    assert r.status_code == 200 and r.json()["ok"] is True and r.json()["counts"]["transfer_request"] == 38
    assert seeded.one("SELECT count(*) FROM {s}.transfer_request") == 38
    assert seeded.one("SELECT count(*) FROM {s}.transfer_request WHERE request_id = %s", (rid,)) == 0
    assert seeded.one("SELECT count(*) FROM {s}.app_role WHERE email = 'keeper@example.com'") == 1
    assert seeded.one("SELECT count(*) FROM {s}.audit_trail") > audit_before        # audit kept + one reset row
    assert seeded.one("SELECT min(event_id) FROM {s}.activity_event") > max_event      # feed cursor keeps increasing
    assert seeded.one("SELECT max(version) FROM {s}.routing_rule_version WHERE rule_id = 'RR-FIN-001'") == 2
    assert seeded.one("SELECT version FROM {s}.routing_rule WHERE rule_id = 'RR-FIN-001'") == 2
    assert client.get("/api/board").json()["data"]["totals"]["count"] == 38
    new = client.post("/api/requests", json={"opportunity_id": "OPP-0059", "justification": "x", "priority": "LOW"},
                      headers=persona("ethan.brooks")).json()
    assert new["request_id"] > rid                        # ids never reused


# ---------------------------------------------------------------------------------------------- people + waves

@needs_pg
def test_people_create_and_out_of_office_self_service(client, seeded):
    body = {"email": "Real.Planner@Partner.example", "display_name": "Real Planner", "title": "Demand Planner",
            "function": "DEMAND", "franchise": None, "region": None, "reason": "pilot user"}
    assert client.post("/api/people", json=body, headers=persona("ethan.brooks", real=OUTSIDER)).status_code == 403
    r = client.post("/api/people", json=body, headers=ADMIN)
    assert r.status_code == 201 and r.json()["email"] == "real.planner@partner.example" and r.json()["is_synthetic"] is False
    assert client.post("/api/people", json=body, headers=ADMIN).json()["code"] == "duplicate"
    assert client.post("/api/people", json={**body, "function": "LEGAL"}, headers=ADMIN).status_code == 400
    me = client.get("/api/me", headers=as_user("real.planner@partner.example")).json()
    assert me["person"]["display_name"] == "Real Planner"
    url = "/api/people/sofia.marchetti%40halcyon-medtech.example"
    away = client.patch(url, json={"ooo_from": "2026-12-20", "ooo_to": "2026-12-31", "delegate_email": p("marcus.hale"),
                                   "reason": "holiday"}, headers=persona("sofia.marchetti", real=OUTSIDER))
    assert away.status_code == 200 and away.json()["ooo_to"] == "2026-12-31" and away.json()["delegate_email"] == p("marcus.hale")
    cleared = client.patch(url, json={"ooo_from": None, "ooo_to": None, "delegate_email": None, "reason": "cancelled trip"},
                           headers=persona("sofia.marchetti", real=OUTSIDER)).json()
    assert cleared["ooo_from"] is None and cleared["delegate_email"] is None
    assert client.patch(url, json={"active": False, "reason": "left"},
                        headers=persona("nina.patel", real=OUTSIDER)).status_code == 403
    assert client.patch(url, json={"title": "Finance Controller", "reason": "self edit"},
                        headers=persona("sofia.marchetti", real=OUTSIDER)).status_code == 403   # title is admin-only
    assert client.patch(url, json={"ooo_from": "2026-12-31", "ooo_to": "2026-12-01", "reason": "typo"},
                        headers=ADMIN).status_code == 400
    assert client.patch(url, json={"delegate_email": p("henrik.olsen"), "reason": "x" * 3},
                        headers=ADMIN).json()["code"] == "invalid_delegate"
    assert client.patch("/api/people/ghost%40halcyon-medtech.example", json={"title": "x", "reason": "x" * 3},
                        headers=ADMIN).status_code == 404
    people = client.get("/api/people?function=FINANCE&include_inactive=true").json()["data"]
    assert p("henrik.olsen") in {x["email"] for x in people}
    assert p("henrik.olsen") not in {x["email"] for x in client.get("/api/people?function=FINANCE").json()["data"]}


@needs_pg
def test_waves_create_activate_close(client, seeded):
    coe = persona("sam.okafor")
    body = {"name": "Wave Jan", "start_date": "2027-01-11", "end_date": "2027-01-24", "goal": "Q1 rebalance",
            "capacity_value_usd": 1_000_000, "capacity_requests": 8}
    assert client.post("/api/waves", json=body, headers=persona("ethan.brooks")).status_code == 403
    assert client.post("/api/waves", json={**body, "end_date": "2027-01-01"}, headers=coe).status_code == 400
    w = client.post("/api/waves", json=body, headers=coe)
    assert w.status_code == 201 and w.json()["status"] == "PLANNED" and w.json()["committed_requests"] == 0
    wid = w.json()["wave_id"]
    active = next(x for x in client.get("/api/waves").json()["data"] if x["status"] == "ACTIVE")
    clash = client.patch(f"/api/waves/{wid}", json={"status": "ACTIVE", "reason": "go"}, headers=coe)
    assert clash.status_code == 409 and clash.json()["code"] == "active_wave_exists"
    assert client.patch(f"/api/waves/{active['wave_id']}", json={"status": "CLOSED", "reason": "sprint over"},
                        headers=coe).json()["status"] == "CLOSED"
    assert client.patch(f"/api/waves/{wid}", json={"status": "ACTIVE", "reason": "go"}, headers=coe).json()["status"] == "ACTIVE"
    assert client.patch(f"/api/waves/{active['wave_id']}", json={"status": "ACTIVE"}, headers=coe).status_code == 409
    detail = client.get(f"/api/waves/{wid}").json()["data"]
    assert detail["wave"]["wave_id"] == wid and detail["backlog"]
    seeded_active = client.get(f"/api/waves/{active['wave_id']}").json()["data"]
    burn = seeded_active["burndown"]
    assert burn and burn[0]["ideal_requests"] >= burn[-1]["ideal_requests"]
    assert seeded_active["velocity"][0]["completed_requests"] == 3


# ---------------------------------------------------------------------------------------------- data model

def test_data_model_domains_cover_every_table_once_and_relationships_resolve(client):
    body = client.get("/api/data-model").json()
    assert set(body) == {"source", "as_of", "degraded_reason", "data"}
    dm = body["data"]
    ids = [t["id"] for t in dm["tables"]]
    assert len(ids) == len(set(ids))
    placed = [t for d in dm["domains"] for t in d["tables"]]
    assert sorted(placed) == sorted(ids)                                   # every table in exactly one domain
    assert [d["name"] for d in dm["domains"]] == ["Network & product", "Inventory & opportunities", "Legacy baseline",
                                                   "Transfer workflow", "Collaboration", "Routing & governance",
                                                   "Planning waves", "Execution (SAP)"]
    assert all(d["tables"] for d in dm["domains"])
    cols = {t["id"]: {c["name"] for c in t["columns"]} for t in dm["tables"]}
    for rel in dm["relationships"]:
        for end in (rel["from"], rel["to"]):
            table, col = end.rsplit(".", 1)
            assert table in cols and col in cols[table], end
    assert set(dm["primary_keys"]) == set(ids)
    assert all(set(pk) <= cols[t] for t, pk in dm["primary_keys"].items())
    layers = {t["layer"] for t in dm["tables"]}
    assert layers == {"bronze", "silver", "gold", "lakebase_serving", "lakebase_app"}
    served = [t for t in dm["tables"] if t["layer"] == "lakebase_serving"]
    assert len(served) == 5 and {t["schema"] for t in served} == {"excess_inventory_serving"}
    assert {t["name"] for t in served} <= {t["name"] for t in dm["tables"] if t["layer"] == "gold"}
    nodes = {n["id"]: n for n in dm["architecture"]["nodes"]}
    assert {n["label"] for n in nodes.values() if n["kind"] == "external"} == {"SAP S/4HANA (ERP)", "Demand planning (IBP)",
                                                                              "Logistics rate card"}
    assert all(e["from"] in nodes and e["to"] in nodes for e in dm["architecture"]["edges"])


@needs_pg
def test_app_schema_documentation_matches_the_real_ddl(seeded):
    from backend.domain.schema import APP_TABLES

    real = {}
    for table, column, dtype in seeded.query("SELECT table_name, column_name, data_type FROM information_schema.columns "
                                             "WHERE table_schema = %s ORDER BY table_name, ordinal_position",
                                             (seeded.app_schema,)):
        real.setdefault(table, []).append((column, dtype))
    assert set(real) == set(APP_TABLES)
    for table, doc in APP_TABLES.items():
        assert [(c[0], c[1]) for c in doc["columns"]] == real[table], table


@needs_pg
def test_health_reports_store_migrations_and_seed(client, seeded):
    h = client.get("/api/health").json()
    assert h["status"] == "ok" and h["lakebase"]["ok"] and h["lakebase"]["latency_ms"] is not None
    assert h["migrations"]["status"] == "ok" and "domain_0001_workflow" in h["migrations"]["applied"]
    assert h["seed"]["status"] == "seeded" and h["seed"]["counts"]["requests"] == 38
    seeded.outage(True)
    down = client.get("/api/health").json()
    assert down["status"] == "degraded" and down["lakebase"]["ok"] is False and down["lakebase"]["error"]
    seeded.outage(False)


def test_local_runs_refuse_the_deployed_app_schema(client, monkeypatch):
    from backend.core import config, migrations

    monkeypatch.setenv("EIT_APP_SCHEMA", "eit")
    config.reset_settings()
    st = migrations.run_all()
    assert st["status"] == "failed" and "eit_dev" in st["error"]
    r = client.post("/api/requests", json={"opportunity_id": "OPP-0059", "justification": "x", "priority": "LOW"},
                    headers=persona("ethan.brooks"))
    assert r.status_code == 503 and r.json()["code"] == "not_provisioned"
    monkeypatch.setenv("DATABRICKS_APP_NAME", "eit")
    config.reset_settings()
    assert migrations.local_guard_error() is None                       # on Databricks Apps the SP may create it


def test_where_it_runs_links_come_from_the_environment(client):
    groups = {g["title"]: g["items"] for g in client.get("/api/platform/resources").json()["groups"]}
    flat = {i["label"]: i for items in groups.values() for i in items}
    assert flat["Project"]["url"] == "https://example.cloud.databricks.com/lakebase/projects/eit-test"
    assert flat["Setup job (lakehouse build → Lakebase sync → grants)"]["url"].endswith("/jobs/111")
    assert flat["SQL warehouse (warehouse read tier)"]["url"].endswith("/sql/warehouses/wh-test")
    assert "simulated" in flat["Execution connector"]["value"]


# ---------------------------------------------------------------------------------------------- hygiene

def test_no_real_emails_or_names_in_shipped_files():
    offenders = []
    for path in (ROOT / "app").rglob("*"):
        if not path.is_file() or "__pycache__" in path.parts or path.suffix in (".pyc", ".png", ".ico", ".woff", ".woff2"):
            continue
        text = path.read_text(encoding="utf-8", errors="ignore").lower()
        if "@databricks.com" in text or "suryasai" in text:
            offenders.append(str(path.relative_to(ROOT)))
    assert offenders == []


def test_model_copies_match_the_contracts():
    for name in ("lakehouse.yml", "workflow_seed.yml"):
        assert (ROOT / "app" / "backend" / "model" / name).read_bytes() == (ROOT / "model" / name).read_bytes(), name
