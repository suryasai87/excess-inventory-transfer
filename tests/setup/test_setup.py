"""Pure logic of the setup scripts (no workspace)."""
from __future__ import annotations

import datetime as dt
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src" / "setup"))
sys.path.insert(0, str(ROOT / "src" / "synth"))

import build_lakehouse as bl  # noqa: E402
import common as c  # noqa: E402
import grant_app as ga  # noqa: E402
import lakebase_sync as ls  # noqa: E402


def test_sql_literals():
    assert c.sql_literal("O'Connor \\ x", "STRING") == "'O\\'Connor \\\\ x'"
    assert c.sql_literal(None, "DOUBLE") == "CAST(NULL AS DOUBLE)"
    assert c.sql_literal(True, "BOOLEAN") == "TRUE"
    assert c.sql_literal(dt.date(2026, 12, 7), "DATE") == "DATE'2026-12-07'"
    assert c.sql_literal(dt.datetime(2026, 12, 7, 9, 30), "TIMESTAMP") == "TIMESTAMP'2026-12-07 09:30:00'"
    assert c.sql_literal(3, "INT") == "3" and c.sql_literal(2.5, "DOUBLE") == "2.5"


def test_create_sql_has_comments_and_properties():
    contract = c.lakehouse_contract(ROOT)
    spec = contract["gold"]["gold_transfer_opportunity"]
    sql = bl.create_sql("cat", "sch", "gold", "gold_transfer_opportunity", spec)
    assert sql.startswith("CREATE OR REPLACE TABLE `cat`.`sch`.`gold_transfer_opportunity`")
    assert "`opportunity_id` STRING COMMENT 'OPP-<n>'" in sql
    assert "'eit.serve' = 'true'" in sql and "'eit.pk' = 'opportunity_id'" in sql


def test_insert_batches_cover_every_row():
    contract = c.lakehouse_contract(ROOT)
    import generate

    rows = generate.build()["bronze_demand_forecast"]
    stmts = bl.insert_batches("cat", "sch", "bronze_demand_forecast", contract["bronze"]["bronze_demand_forecast"], rows)
    assert len(stmts) == -(-len(rows) // bl.BATCH_ROWS)
    assert sum(s.count("\n(") for s in stmts) == len(rows)


def test_serve_tables_from_contract():
    served = dict(c.serve_tables(c.lakehouse_contract(ROOT)))
    assert served == {"gold_excess_position": ["position_id"], "gold_transfer_opportunity": ["opportunity_id"],
                      "gold_lane_summary": ["lane"], "gold_cycle_time_monthly": ["month"],
                      "gold_misroute_causes": ["stage", "cause"]}


def test_synced_spec():
    spec = ls.synced_spec("cat", "sch", "proj", "gold_lane_summary", ["lane"])["spec"]
    assert spec["source_table_full_name"] == "cat.sch.gold_lane_summary"
    assert spec["scheduling_policy"] == "SNAPSHOT" and spec["branch"] == "projects/proj/branches/production"


def test_assess_never_treats_stale_online_as_fresh():
    base = "2026-12-09T10:00:00Z"
    assert ls.assess({"detailed_state": "SYNCED_TABLE_ONLINE_NO_PENDING_UPDATE", "last_sync": {"sync_end_time": base}}, base)[0] == "waiting"
    assert ls.assess({"detailed_state": "SYNCED_TABLE_ONLINE_NO_PENDING_UPDATE",
                      "last_sync": {"sync_end_time": "2026-12-09T10:05:00.123456789Z"}}, base)[0] == "fresh"
    assert ls.assess({"detailed_state": "SYNCED_TABLE_PROVISIONING_PIPELINE_RESOURCES"}, None)[0] == "waiting"
    assert ls.assess({"detailed_state": "SYNCED_TABLE_OFFLINE_FAILED"}, None)[0] == "failed"


def test_poll_times_out():
    clock = iter(range(0, 10_000, 100))
    verdict, _, _ = ls.poll_until_fresh(lambda: {"detailed_state": "SYNCED_TABLE_PROVISIONING"}, None, timeout_s=250,
                                        poll_s=0, sleep=lambda s: None, clock=lambda: next(clock))
    assert verdict == "timeout"


def test_grants():
    plan = ga.uc_plan("cat", "s", "s_serving")
    assert [p["name"] for p in plan] == ["cat", "cat.s", "cat.s_serving"]
    assert ga.grant_sql(plan[1], "abc-123") == "GRANT USE SCHEMA, SELECT ON SCHEMA `cat`.`s` TO `abc-123`"
    assert ga.pg_grant_sql("s_serving", 'r"x')[0] == 'GRANT USAGE ON SCHEMA "s_serving" TO "r""x"'
    assert ga.role_id_for("excess-inventory-transfer") == "sp-excess-inventory-transfer"
    assert ga.role_id_for("9_App") == "sp-9-app"


def test_story_checks_flag_bad_data():
    import generate

    t = generate.build()
    assert bl.check_stories(t) == []
    t["gold_transfer_opportunity"] = [dict(o, registered_in_dest=True) for o in t["gold_transfer_opportunity"]]
    assert "no unregistered-destination opportunity" in bl.check_stories(t)
