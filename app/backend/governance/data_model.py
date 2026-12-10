"""The ER data-model payload (``GET /api/data-model``, CONTRACT §7) for the explorer
(Architecture → Domains → Entities → Columns).

Built from ``model/lakehouse.yml`` (bronze / silver / gold, UC comments; ``serve: true`` gold tables also appear as
their Lakebase serving copies) and the app-schema documentation in ``domain/schema.py`` (``APP_TABLES``, checked
against the real DDL by a test). Every table sits in exactly one of the eight business domains.

Table ids are qualified ``<schema>.<table>`` because each served gold table exists twice (Unity Catalog and the
Lakebase serving schema) under the same name; ``domains[].tables``, ``primary_keys`` keys and relationship ends
(``<schema>.<table>.<column>``) all use the ids. Relationships are DECLARED logical foreign keys (enforced in
Postgres for the app schema, documented for Unity Catalog) — never guessed at runtime.
"""
from __future__ import annotations

from typing import Any

from backend.core import catalog
from backend.core.config import get_settings
from backend.domain.schema import APP_TABLES

DOMAINS: list[dict[str, str]] = [
    {"key": "network", "name": "Network & product",
     "description": "Distribution centres and hubs, the SKU master with trade attributes, destination registrations and "
                    "the region-to-region logistics rate card."},
    {"key": "inventory", "name": "Inventory & opportunities",
     "description": "Batch stock and forecast become positions; excess above target days of supply is matched to "
                    "shortfalls as scored cross-region transfer opportunities (served from Lakebase)."},
    {"key": "history", "name": "Legacy baseline",
     "description": "18 months of email-era transfers: cycle time per stage, misroutes and their causes — the "
                    "baseline the app is measured against."},
    {"key": "workflow", "name": "Transfer workflow",
     "description": "Transfer requests and their Finance → Trade → IBP approval steps, with idempotency receipts."},
    {"key": "collaboration", "name": "Collaboration",
     "description": "Threaded, stage-tagged comments with @mentions, notifications and the live activity feed."},
    {"key": "routing", "name": "Routing & governance",
     "description": "The people directory, versioned routing rules, reroutes, in-app roles and the append-only audit trail."},
    {"key": "waves", "name": "Planning waves", "description": "Two-week transfer waves (sprints) with capacity."},
    {"key": "execution", "name": "Execution (SAP)",
     "description": "Stock transport orders and goods movements from the simulated SAP S/4HANA connector."},
]
YAML_DOMAIN = {"network": "network", "product": "network", "inventory": "inventory", "history": "history"}

# (from "<logical schema>.<table>.<col>", to …, label) — logical schemas: uc / serving / app
RELATIONSHIPS: list[tuple[str, str, str]] = [
    ("uc.bronze_inventory_snapshot.location_id", "uc.bronze_location_master.location_id", "stock at location"),
    ("uc.bronze_inventory_snapshot.sku", "uc.bronze_material_master.sku", "stock of material"),
    ("uc.bronze_demand_forecast.location_id", "uc.bronze_location_master.location_id", "forecast for location"),
    ("uc.bronze_demand_forecast.sku", "uc.bronze_material_master.sku", "forecast of material"),
    ("uc.bronze_product_registration.sku", "uc.bronze_material_master.sku", "registration of material"),
    ("uc.bronze_transfer_history.sku", "uc.bronze_material_master.sku", "legacy move of material"),
    ("uc.bronze_transfer_history.source_location", "uc.bronze_location_master.location_id", "shipped from"),
    ("uc.bronze_transfer_history.dest_location", "uc.bronze_location_master.location_id", "shipped to"),
    ("uc.silver_inventory_position.location_id", "uc.bronze_location_master.location_id", "position at location"),
    ("uc.silver_inventory_position.sku", "uc.bronze_material_master.sku", "position of material"),
    ("uc.silver_transfer_history.legacy_request_id", "uc.bronze_transfer_history.legacy_request_id", "conformed from"),
    ("uc.gold_excess_position.location_id", "uc.bronze_location_master.location_id", "excess at location"),
    ("uc.gold_excess_position.sku", "uc.bronze_material_master.sku", "excess of material"),
    ("uc.gold_transfer_opportunity.sku", "uc.bronze_material_master.sku", "opportunity for material"),
    ("uc.gold_transfer_opportunity.source_location", "uc.bronze_location_master.location_id", "move from"),
    ("uc.gold_transfer_opportunity.dest_location", "uc.bronze_location_master.location_id", "move to"),
    ("uc.gold_cycle_time_monthly.month", "uc.silver_transfer_history.month", "aggregates legacy month"),
    ("uc.gold_misroute_causes.cause", "uc.silver_transfer_history.misroute_cause", "aggregates misroute cause"),
    ("serving.gold_excess_position.position_id", "uc.gold_excess_position.position_id", "synced copy (SNAPSHOT)"),
    ("serving.gold_transfer_opportunity.opportunity_id", "uc.gold_transfer_opportunity.opportunity_id",
     "synced copy (SNAPSHOT)"),
    ("serving.gold_lane_summary.lane", "uc.gold_lane_summary.lane", "synced copy (SNAPSHOT)"),
    ("serving.gold_cycle_time_monthly.month", "uc.gold_cycle_time_monthly.month", "synced copy (SNAPSHOT)"),
    ("serving.gold_misroute_causes.cause", "uc.gold_misroute_causes.cause", "synced copy (SNAPSHOT)"),
    ("app.transfer_request.opportunity_id", "serving.gold_transfer_opportunity.opportunity_id", "raised from opportunity"),
    ("app.transfer_request.sku", "uc.bronze_material_master.sku", "material moved"),
    ("app.transfer_request.source_location", "uc.bronze_location_master.location_id", "ships from"),
    ("app.transfer_request.dest_location", "uc.bronze_location_master.location_id", "ships to"),
    ("app.transfer_request.wave_id", "app.transfer_wave.wave_id", "planned in wave"),
    ("app.transfer_request.requester_email", "app.person.email", "requested by"),
    ("app.approval_step.request_id", "app.transfer_request.request_id", "approval of request"),
    ("app.approval_step.assignee_email", "app.person.email", "assigned to"),
    ("app.approval_step.rule_id", "app.routing_rule.rule_id", "routed by rule"),
    ("app.routing_rule.approver_email", "app.person.email", "approver"),
    ("app.routing_rule.backup_email", "app.person.email", "backup approver"),
    ("app.routing_rule_version.rule_id", "app.routing_rule.rule_id", "version of rule"),
    ("app.person.delegate_email", "app.person.email", "delegates to"),
    ("app.reroute_event.request_id", "app.transfer_request.request_id", "reroute of request"),
    ("app.reroute_event.step_id", "app.approval_step.step_id", "reroute of step"),
    ("app.reroute_event.rule_id", "app.routing_rule.rule_id", "rule that misrouted"),
    ("app.comment.request_id", "app.transfer_request.request_id", "comment on request"),
    ("app.comment.parent_id", "app.comment.comment_id", "reply to"),
    ("app.notification.request_id", "app.transfer_request.request_id", "about request"),
    ("app.notification.recipient_email", "app.person.email", "sent to"),
    ("app.activity_event.request_id", "app.transfer_request.request_id", "activity on request"),
    ("app.sap_movement_order.request_id", "app.transfer_request.request_id", "executes request"),
    ("app.sap_movement_order.supplying_plant", "uc.bronze_location_master.location_id", "supplying plant"),
    ("app.sap_movement_order.receiving_plant", "uc.bronze_location_master.location_id", "receiving plant"),
    ("app.action_receipt.request_id", "app.transfer_request.request_id", "receipt for request"),
    ("app.audit_trail.signature_id", "app.e_signature.signature_id", "signed by"),
]


def _schemas() -> dict[str, str]:
    s = get_settings()
    return {"uc": s.schema, "serving": s.serving_schema, "app": s.app_schema}


def _resolve(end: str) -> tuple[str, str]:
    """``"uc.table.col"`` → (``"<schema>.<table>"``, col)."""
    logical, table, col = end.split(".", 2)
    return f"{_schemas()[logical]}.{table}", col


def relationships() -> list[dict[str, Any]]:
    out = []
    for i, (f, t, label) in enumerate(RELATIONSHIPS, start=1):
        ft, fc = _resolve(f)
        tt, tc = _resolve(t)
        kind = "sync" if label.startswith("synced") else ("lakebase" if f.startswith("app.") or t.startswith("app.")
                                                          else "medallion")
        out.append({"id": f"rel-{i:02d}", "from": f"{ft}.{fc}", "to": f"{tt}.{tc}", "label": label,
                    "from_table": ft, "from_columns": [fc], "to_table": tt, "to_columns": [tc], "kind": kind,
                    "enforced": f.startswith("app.") and t.startswith("app.")})
    return out


def tables() -> list[dict[str, Any]]:
    sch = _schemas()
    s = get_settings()
    fks: dict[str, dict[str, str]] = {}
    for r in relationships():
        fks.setdefault(r["from_table"], {})[r["from_columns"][0]] = r["to"]
    out: list[dict[str, Any]] = []
    for name, spec in catalog.tables().items():
        tid = f"{sch['uc']}.{name}"
        dom = YAML_DOMAIN.get(spec.domain, "inventory")
        out.append(_table(tid, name, sch["uc"], spec.layer, spec.comment, list(spec.pk),
                          [(c, t, spec.comments.get(c, "")) for c, t in spec.columns.items()], dom, "uc",
                          f"{s.catalog or '<catalog>'}.{sch['uc']}.{name}", fks.get(tid, {})))
        if spec.serve:
            sid = f"{sch['serving']}.{name}"
            out.append(_table(sid, name, sch["serving"], "lakebase_serving",
                              f"Lakebase SNAPSHOT synced copy of {name} — the app's first read tier. {spec.comment}",
                              list(spec.pk), [(c, t, spec.comments.get(c, "")) for c, t in spec.columns.items()], dom,
                              "lakebase", f"{sch['serving']}.{name}", fks.get(sid, {})))
    for name, doc in APP_TABLES.items():
        tid = f"{sch['app']}.{name}"
        out.append(_table(tid, name, sch["app"], "lakebase_app", doc["comment"], list(doc["pk"]),
                          [(c[0], c[1], c[2]) for c in doc["columns"]], doc["domain"], "lakebase",
                          f"{sch['app']}.{name}", fks.get(tid, {})))
    return out


def _table(tid: str, name: str, schema: str, layer: str, comment: str, pk: list[str], cols: list[tuple[str, str, str]],
           domain: str, store: str, full_name: str, fks: dict[str, str]) -> dict[str, Any]:
    return {"id": tid, "name": name, "schema": schema, "layer": layer, "store": store, "full_name": full_name,
            "domain": next(d["name"] for d in DOMAINS if d["key"] == domain), "comment": comment, "primary_key": pk,
            "columns": [{"name": c, "type": t, "comment": cm, "pk": c in pk, "fk": fks.get(c)} for c, t, cm in cols]}


def architecture() -> dict[str, Any]:
    s = get_settings()
    nodes = [
        {"id": "sap", "label": "SAP S/4HANA (ERP)", "kind": "external", "lane": "outside",
         "sublabel": "plants, materials, stock — referenced, never copied back"},
        {"id": "ibp", "label": "Demand planning (IBP)", "kind": "external", "lane": "outside",
         "sublabel": "consensus forecast"},
        {"id": "ratecard", "label": "Logistics rate card", "kind": "external", "lane": "outside",
         "sublabel": "freight, duty and lead time per lane"},
        {"id": "uc_bronze", "label": "Bronze", "kind": "uc", "lane": "bronze",
         "sublabel": f"{s.catalog or '<catalog>'}.{s.schema} · raw extracts (synthetic)"},
        {"id": "uc_silver", "label": "Silver", "kind": "uc", "lane": "silver", "sublabel": "positions + conformed history"},
        {"id": "uc_gold", "label": "Gold", "kind": "uc", "lane": "gold",
         "sublabel": "excess, opportunities, lanes, legacy baseline"},
        {"id": "lb_serving", "label": "Lakebase serving", "kind": "lakebase", "lane": "lakebase",
         "sublabel": f"{s.serving_schema} · SNAPSHOT synced gold (read-only)"},
        {"id": "lb_app", "label": "Lakebase app schema", "kind": "lakebase", "lane": "lakebase",
         "sublabel": f"{s.app_schema} · workflow system of record"},
        {"id": "app", "label": "Excess Inventory Transfer app", "kind": "app", "lane": "app",
         "sublabel": "FastAPI + React · Databricks Apps"},
        {"id": "llm", "label": "Model serving — approver brief", "kind": "ml", "lane": "ml",
         "sublabel": f"{s.llm_endpoint} · read-only, rules brief fallback"},
        {"id": "sap_sim", "label": "SAP connector (simulated)", "kind": "app", "lane": "app",
         "sublabel": "STO numbers + goods movements, labelled simulated"},
    ]
    edges = [
        {"from": "sap", "to": "uc_bronze", "label": "master data + stock extract"},
        {"from": "ibp", "to": "uc_bronze", "label": "forecast extract"},
        {"from": "ratecard", "to": "uc_bronze", "label": "lane costs"},
        {"from": "uc_bronze", "to": "uc_silver", "label": "conform"},
        {"from": "uc_silver", "to": "uc_gold", "label": "excess → opportunities"},
        {"from": "uc_gold", "to": "lb_serving", "label": "synced tables (SNAPSHOT)"},
        {"from": "lb_serving", "to": "app", "label": "read tier 1"},
        {"from": "uc_gold", "to": "app", "label": "read tier 2 (SQL warehouse)"},
        {"from": "app", "to": "lb_app", "label": "governed writes (one transaction, FOR UPDATE)"},
        {"from": "app", "to": "llm", "label": "context brief (read-only)"},
        {"from": "app", "to": "sap_sim", "label": "send to SAP"},
        {"from": "sap_sim", "to": "sap", "label": "simulated — no write-back"},
    ]
    return {"nodes": nodes, "edges": edges}


def payload() -> dict[str, Any]:
    ts = tables()
    sch = _schemas()
    s = get_settings()
    domains = []
    for d in DOMAINS:
        ids = [t["id"] for t in ts if t["domain"] == d["name"]]
        domains.append({"name": d["name"], "description": d["description"], "tables": ids})
    schemas = [
        {"name": sch["uc"], "full_name": f"{s.catalog or '<catalog>'}.{sch['uc']}", "store": "uc",
         "comment": "Unity Catalog medallion (bronze → silver → gold) built by the setup job — synthetic, deterministic"},
        {"name": sch["serving"], "full_name": sch["serving"], "store": "lakebase", "layer": "lakebase_serving",
         "comment": "Lakebase Postgres schema of the SNAPSHOT synced gold tables (read-only)"},
        {"name": sch["app"], "full_name": sch["app"], "store": "lakebase", "layer": "lakebase_app",
         "comment": "Lakebase app schema created and owned by the app service principal (startup migrations)"},
    ]
    return {"schemas": schemas, "tables": ts, "domains": domains, "relationships": relationships(),
            "primary_keys": {t["id"]: t["primary_key"] for t in ts}, "architecture": architecture()}
