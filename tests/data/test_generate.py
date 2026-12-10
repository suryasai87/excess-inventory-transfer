"""Generator ↔ contract ↔ snapshot: deterministic, contract-shaped, planted stories hold, shipped copies in step."""
from __future__ import annotations

import datetime as dt
import filecmp
import json
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src" / "synth"))
import generate  # noqa: E402

CONTRACT = yaml.safe_load((ROOT / "model" / "lakehouse.yml").read_text())
SPARK_PY = {"STRING": str, "INT": int, "DOUBLE": (int, float), "BOOLEAN": bool, "DATE": dt.date, "TIMESTAMP": dt.datetime}


@pytest.fixture(scope="module")
def tables():
    return generate.build()


def _specs():
    for layer in ("bronze", "silver", "gold"):
        for name, spec in CONTRACT[layer].items():
            yield layer, name, spec


def test_deterministic(tables):
    again = generate.build()
    assert json.dumps(again, default=str, sort_keys=True) == json.dumps(tables, default=str, sort_keys=True)


def test_every_contract_table_generated_and_nothing_else(tables):
    assert set(tables) == {name for _, name, _ in _specs()}


@pytest.mark.parametrize("layer,name,spec", list(_specs()), ids=lambda v: v if isinstance(v, str) else "")
def test_columns_and_types_match_contract(tables, layer, name, spec):
    rows = tables[name]
    assert rows, f"{name} is empty"
    cols = [c[0] for c in spec["columns"]]
    for r in rows:
        assert list(r) == cols or set(r) == set(cols), f"{name}: row keys {sorted(r)} != contract {sorted(cols)}"
    for col, typ, comment in spec["columns"]:
        assert comment.strip(), f"{name}.{col} needs a comment"
        want = SPARK_PY[typ]
        for r in rows:
            v = r[col]
            if v is None:
                continue
            if typ == "DATE":
                assert isinstance(v, dt.date) and not isinstance(v, dt.datetime), f"{name}.{col}={v!r}"
            elif typ == "INT":
                assert isinstance(v, int) and not isinstance(v, bool), f"{name}.{col}={v!r}"
            else:
                assert isinstance(v, want), f"{name}.{col}={v!r} is not {typ}"


@pytest.mark.parametrize("layer,name,spec", list(_specs()), ids=lambda v: v if isinstance(v, str) else "")
def test_primary_keys_unique(tables, layer, name, spec):
    pk = spec["pk"]
    keys = [tuple(r[k] for k in pk) for r in tables[name]]
    assert len(keys) == len(set(keys)), f"{name}: duplicate {pk}"
    assert all(all(v is not None for v in k) for k in keys)


def test_planted_stories(tables):
    opps = tables["gold_transfer_opportunity"]
    assert sum(1 for o in opps if (o["source_region"], o["dest_region"]) == ("NA", "EMEA")) >= 15
    assert sum(1 for o in opps if o["months_to_expiry"] < 9) >= 8
    assert any(not o["registered_in_dest"] for o in opps)
    assert all(o["source_region"] != o["dest_region"] for o in opps), "only cross-region moves"
    assert all(o["net_benefit_usd"] == pytest.approx(o["write_off_avoided_usd"] - o["freight_est_usd"] - o["duty_est_usd"], abs=0.02) for o in opps)
    unreg = next(o for o in opps if o["opportunity_id"] == "OPP-0034")
    assert (unreg["source_location"], unreg["dest_location"], unreg["registered_in_dest"]) == ("US-MEM", "JP-OSA", False), \
        "the seed's Trade-rejected request relies on OPP-0034 being the unregistered US-MEM → JP-OSA move"
    cyc = tables["gold_cycle_time_monthly"]
    n = sum(r["requests"] for r in cyc)
    avg = sum(r["avg_cycle_days"] * r["requests"] for r in cyc) / n
    mis = sum(r["misroute_rate"] * r["requests"] for r in cyc) / n
    assert 8.0 <= avg <= 10.0
    assert 0.20 <= mis <= 0.30
    causes = {r["cause"] for r in tables["gold_misroute_causes"]}
    assert causes == {"WRONG_FRANCHISE_OWNER", "APPROVER_CHANGED_ROLE", "OUT_OF_OFFICE", "VALUE_THRESHOLD"}
    assert sum(r["share"] for r in tables["gold_misroute_causes"]) == pytest.approx(1.0, abs=0.01)


def test_seed_manual_gap_request_is_possible(tables):
    """The seed's manual Vision BR-CPS → US-IND request needs a Vision SKU stocked at BR-CPS."""
    vision = {m["sku"] for m in tables["bronze_material_master"] if m["franchise"] == "Vision"}
    assert any(p["location_id"] == "BR-CPS" and p["sku"] in vision for p in tables["silver_inventory_position"])


def test_snapshot_matches_generator(tables):
    snap = ROOT / "app" / "backend" / "data" / "snapshot"
    for name, rows in tables.items():
        if not name.startswith("gold_"):
            continue
        payload = json.loads((snap / f"{name}.json").read_text())
        assert payload["table"] == name and payload["as_of"] == generate.AS_OF.isoformat()
        assert payload["rows"] == json.loads(json.dumps(rows, default=lambda v: v.isoformat())), \
            f"{name}: snapshot drifted — run python3 scripts/export_snapshot.py"


@pytest.mark.parametrize("name", ["lakehouse.yml", "workflow_seed.yml"])
def test_app_model_copies_in_step(name):
    assert filecmp.cmp(ROOT / "model" / name, ROOT / "app" / "backend" / "model" / name, shallow=False), \
        f"app/backend/model/{name} differs from model/{name} — copy it"


def test_workflow_seed_traps():
    seed = yaml.safe_load((ROOT / "model" / "workflow_seed.yml").read_text())
    people = {p["email"]: p for p in seed["people"]}
    rules = {r["rule_id"]: r for r in seed["routing_rules"]}
    for r in rules.values():
        assert r["approver"] in people and (not r.get("backup") or r["backup"] in people)
    assert people["henrik.olsen"].get("active") is False and rules["RR-FIN-010"]["approver"] == "henrik.olsen"
    assert people["lukas.brenner"]["delegate"] == "sofia.marchetti" and people["lukas.brenner"]["ooo_from_days"] <= 0 <= people["lukas.brenner"]["ooo_to_days"]
    assert not any(r["stage"] == "FINANCE" and r["franchise"] in ("Vision", "*") and r["source_region"] in ("LATAM", "*")
                   and not r.get("min_value_usd") for r in rules.values())
    assert rules["RR-IBP-005"]["dest_region"] == rules["RR-IBP-006"]["dest_region"] == "EMEA"
    assert rules["RR-FIN-020"]["min_value_usd"] == 400000 and rules["RR-FIN-020"]["priority"] == 10
    text = (ROOT / "model" / "workflow_seed.yml").read_text()
    assert "@databricks.com" not in text and "suryasai" not in text
