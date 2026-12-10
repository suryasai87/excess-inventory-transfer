#!/usr/bin/env bash
# Run the backend locally against the hosted workspace (the Vite dev server proxies /api here).
#
#   scripts/run_local.sh                               live tiers (Lakebase serving → warehouse → snapshot)
#   EIT_FORCE_TIER=synthetic scripts/run_local.sh      snapshot + synthetic workflow view only (no network)
#   EIT_PROFILE=OTHER PORT=8061 scripts/run_local.sh
#
# IMPORTANT — Lakebase schema ownership: the deployed app's service principal must CREATE and OWN the app schema
# `eit` (it runs the migrations on first start). If a local run used EIT_APP_SCHEMA=eit, YOUR user would create and
# own `eit` and the deployed app would then fail with "permission denied for schema eit" (42501). Local runs therefore
# use EIT_APP_SCHEMA=eit_dev (a schema your user owns); this script refuses `eit`, and the backend itself refuses to
# migrate `eit` anywhere but on Databricks Apps.
#
# Workspace defaults below are for local runs only; the deployed app gets every EIT_* value from resources/app.yml.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export EIT_PROFILE="${EIT_PROFILE:-<your-workspace>}"
DB="databricks -p $EIT_PROFILE"

export EIT_APP_NAME="${EIT_APP_NAME:-excess-inventory-transfer}"
export EIT_CATALOG="${EIT_CATALOG:-main}"
export EIT_SCHEMA="${EIT_SCHEMA:-excess_inventory}"
export EIT_SERVING_SCHEMA="${EIT_SERVING_SCHEMA:-${EIT_SCHEMA}_serving}"
export EIT_WAREHOUSE_ID="${EIT_WAREHOUSE_ID:?set EIT_WAREHOUSE_ID to a SQL warehouse id}"
export EIT_LAKEBASE_PROJECT="${EIT_LAKEBASE_PROJECT:-excess-inventory-transfer}"
export EIT_LAKEBASE_BRANCH="${EIT_LAKEBASE_BRANCH:-production}"
export EIT_LAKEBASE_ENDPOINT="${EIT_LAKEBASE_ENDPOINT:-primary}"
export EIT_APP_SCHEMA="${EIT_APP_SCHEMA:-eit_dev}"
if [[ "$EIT_APP_SCHEMA" == "eit" ]]; then
  echo "refusing EIT_APP_SCHEMA=eit locally — the deployed app's service principal must own it (use eit_dev)" >&2
  exit 2
fi
export EIT_AI_ENABLED="${EIT_AI_ENABLED:-true}"
export EIT_DEMO_PERSONAS="${EIT_DEMO_PERSONAS:-true}"
export EIT_ALLOW_MUTATIONS="${EIT_ALLOW_MUTATIONS:-true}"

ME="$($DB current-user me -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)["userName"].lower())')"
export EIT_LOCAL_USER="${EIT_LOCAL_USER:-$ME}"
export EIT_PLATFORM_ADMINS="${EIT_PLATFORM_ADMINS:-$ME}"

# setup job id from the deployed bundle, when it exists (Where-it-runs link)
if [[ -z "${EIT_SETUP_JOB_ID:-}" ]]; then
  SETUP_ID="$(cd "$ROOT" && $DB bundle summary -t "${TARGET:-hosted}" -o json 2>/dev/null | python3 -c '
import json, sys
try:
    jobs = json.load(sys.stdin)["resources"].get("jobs", {})
except Exception:
    jobs = {}
print((jobs.get("eit_setup") or {}).get("id") or "")' || true)"
  export EIT_SETUP_JOB_ID="${SETUP_ID:-none}"
fi

# EIT_PORT, not DATABRICKS_APP_PORT: that variable marks "running on Databricks Apps" (identity + schema rules)
export EIT_PORT="${PORT:-${EIT_PORT:-8050}}"
echo "backend → http://localhost:$EIT_PORT  (user $EIT_LOCAL_USER, app schema $EIT_APP_SCHEMA, tier ${EIT_FORCE_TIER:-auto})"
cd "$ROOT/app"
exec uv run -q --no-project --python 3.11 \
  --with-requirements requirements.txt python app.py
