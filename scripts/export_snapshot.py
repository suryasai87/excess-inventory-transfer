"""Write the shipped snapshot tier: every gold table of model/lakehouse.yml as app/backend/data/snapshot/<table>.json.

The snapshot is produced by the same deterministic generator the setup job writes to Unity Catalog, so the
synthetic tier shows exactly the numbers the Lakebase and warehouse tiers serve (tests/data checks the drift).

    python3 scripts/export_snapshot.py
"""
from __future__ import annotations

import datetime as dt
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src" / "synth"))

import generate  # noqa: E402

OUT = ROOT / "app" / "backend" / "data" / "snapshot"


def _default(v):
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()
    raise TypeError(f"not JSON serialisable: {type(v).__name__}")


def main() -> None:
    tables = generate.build()
    OUT.mkdir(parents=True, exist_ok=True)
    for name, rows in tables.items():
        if not name.startswith("gold_"):
            continue
        payload = {"table": name, "as_of": generate.AS_OF.isoformat(), "rows": rows}
        (OUT / f"{name}.json").write_text(json.dumps(payload, default=_default, indent=None, separators=(",", ":")) + "\n")
        print(f"{name:30s} {len(rows):5d} rows")


if __name__ == "__main__":
    main()
