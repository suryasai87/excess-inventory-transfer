"""Build the Unity Catalog medallion (bronze → silver → gold) from the deterministic generator.

    python3 src/setup/build_lakehouse.py --profile DEFAULT --catalog main \
        --warehouse-id <id> [--schema excess_inventory] [--mode install|verify]

install  CREATE SCHEMA IF NOT EXISTS; for every table of model/lakehouse.yml: CREATE OR REPLACE TABLE with the
         contract's column types + comments and the table comment (domain + layer in TBLPROPERTIES), then batched
         INSERT … VALUES of src/synth/generate.py output; then verify.
verify   row count per table == generator output, and the planted stories hold in gold (NA → EMEA moves,
         expiry < 9 months, unregistered destinations, legacy cycle 8–10 days, misroute rate 20–30 %).

Runs through the SQL warehouse (Statement Execution API) so it works the same on a laptop and as a serverless job
task. Raises on any failure (never sys.exit(0) — a job task would report it as FAILED).
"""
from __future__ import annotations

import time
from typing import Any


def _bootstrap() -> None:
    import sys
    from pathlib import Path

    try:
        here = Path(__file__).resolve().parent
    except NameError:  # pragma: no cover
        here = None
    for i, a in enumerate(sys.argv):
        if a == "--root" and i + 1 < len(sys.argv):
            here = Path(sys.argv[i + 1]) / "src" / "setup"
    if here and str(here) not in sys.path:
        sys.path.insert(0, str(here))


_bootstrap()
import common as c  # noqa: E402

c.bootstrap_path()
import generate  # noqa: E402

BATCH_ROWS = 400


def create_sql(catalog: str, schema: str, layer: str, name: str, spec: dict[str, Any]) -> str:
    cols = ",\n  ".join(f"`{col}` {typ} COMMENT {c.sql_str(comment)}" for col, typ, comment in spec["columns"])
    props = {"eit.layer": layer, "eit.domain": spec.get("domain", ""), "eit.pk": ",".join(spec.get("pk") or []),
             "eit.serve": str(bool(spec.get("serve"))).lower(), "eit.source": "src/synth/generate.py (synthetic)"}
    tblprops = ", ".join(f"{c.sql_str(k)} = {c.sql_str(v)}" for k, v in props.items())
    comment = f"[{layer}] {spec.get('comment', '')} Halcyon MedTech (synthetic)."
    return (f"CREATE OR REPLACE TABLE {c.fq(catalog, schema, name)} (\n  {cols}\n) USING DELTA "
            f"COMMENT {c.sql_str(comment)} TBLPROPERTIES ({tblprops})")


def insert_batches(catalog: str, schema: str, name: str, spec: dict[str, Any], rows: list[dict]) -> list[str]:
    names = [col for col, _, _ in spec["columns"]]
    types = {col: typ for col, typ, _ in spec["columns"]}
    extra = set(rows[0]) - set(names) if rows else set()
    missing = set(names) - set(rows[0]) if rows else set()
    if extra or missing:
        raise ValueError(f"{name}: generator columns differ from the contract (extra {sorted(extra)}, missing {sorted(missing)})")
    head = f"INSERT INTO {c.fq(catalog, schema, name)} ({', '.join(f'`{n}`' for n in names)}) VALUES\n"
    out = []
    for i in range(0, len(rows), BATCH_ROWS):
        vals = ",\n".join("(" + ", ".join(c.sql_literal(r[n], types[n]) for n in names) + ")" for r in rows[i:i + BATCH_ROWS])
        out.append(head + vals)
    return out


def check_stories(tables: dict[str, list[dict]]) -> list[str]:
    """Planted-story assertions (same as tests/data) — returned as a list of failures."""
    fails = []
    opps = tables["gold_transfer_opportunity"]
    if sum(1 for o in opps if (o["source_region"], o["dest_region"]) == ("NA", "EMEA")) < 15:
        fails.append("fewer than 15 NA→EMEA opportunities")
    if sum(1 for o in opps if o["months_to_expiry"] < 9) < 8:
        fails.append("fewer than 8 expiry-risk opportunities")
    if not any(not o["registered_in_dest"] for o in opps):
        fails.append("no unregistered-destination opportunity")
    cyc = tables["gold_cycle_time_monthly"]
    n = sum(r["requests"] for r in cyc)
    avg = sum(r["avg_cycle_days"] * r["requests"] for r in cyc) / max(1, n)
    mis = sum(r["misroute_rate"] * r["requests"] for r in cyc) / max(1, n)
    if not 8.0 <= avg <= 10.0:
        fails.append(f"legacy avg cycle {avg:.2f} d outside 8–10")
    if not 0.20 <= mis <= 0.30:
        fails.append(f"legacy misroute rate {mis:.1%} outside 20–30 %")
    return fails


def main(argv: list[str] | None = None) -> None:
    ap = c.build_parser(__doc__.splitlines()[0], modes=["install", "verify"], default_mode="install")
    args = c.parse_args(ap, argv)
    w = c.workspace_client(args.profile)
    wh = c.Warehouse(w, args.warehouse_id)
    contract = c.lakehouse_contract(args.root)
    tables = generate.build()
    specs = c.contract_tables(contract)
    unknown = set(tables) - {n for _, n, _ in specs}
    if unknown:
        raise RuntimeError(f"generator tables missing from model/lakehouse.yml: {sorted(unknown)}")

    t0 = time.monotonic()
    if args.mode == "install":
        wh.execute(f"CREATE SCHEMA IF NOT EXISTS `{args.catalog}`.`{args.schema}` COMMENT "
                   f"{c.sql_str('Excess Inventory Transfer — synthetic medallion (Halcyon MedTech). Built by the setup job from src/synth/generate.py.')}")

        def build_one(item):
            layer, name, spec = item
            wh.execute(create_sql(args.catalog, args.schema, layer, name, spec))
            stmts = insert_batches(args.catalog, args.schema, name, spec, tables[name])
            for s in stmts:
                wh.execute(s, timeout_s=600)
            return name, len(tables[name]), len(stmts)

        results = c.parallel(build_one, specs, workers=4)
        errors = [f"{specs[i][1]}: {r}" for i, r in enumerate(results) if isinstance(r, Exception)]
        if errors:
            raise RuntimeError("lakehouse build failed:\n  " + "\n  ".join(errors))
        c.log("ok", f"{len(specs)} tables written in {time.monotonic() - t0:.0f}s")

    rows = []
    fails = []
    for layer, name, _ in specs:
        n = int(wh.execute(f"SELECT COUNT(*) FROM {c.fq(args.catalog, args.schema, name)}").scalar() or 0)
        want = len(tables[name])
        rows.append([layer, name, want, n, "OK" if n == want else "MISMATCH"])
        if n != want:
            fails.append(f"{name}: {n} rows in UC, generator has {want}")
    c.print_table(["layer", "table", "expected", "UC rows", "check"], rows,
                  title=f"{args.catalog}.{args.schema} — {len(specs)} tables")
    fails += check_stories(tables)
    if fails:
        raise RuntimeError(f"{len(fails)} lakehouse check(s) failed:\n  " + "\n  ".join(fails))
    c.log("ok", "row counts match the generator and the planted stories hold")


if __name__ == "__main__":
    main()
