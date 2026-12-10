#!/usr/bin/env bash
# Orchestrated deploy of excess-inventory-transfer (bundle + data + app + grants + verification).
#
#   scripts/deploy.sh                      full: build UI → bundle deploy → setup job → app deploy → grants → verify
#   scripts/deploy.sh --code-only          build UI → bundle deploy → app deploy → verify (data untouched)
#   scripts/deploy.sh --skip-frontend      reuse the existing app/static build
#   BUNDLE_VAR_catalog=<catalog> BUNDLE_VAR_warehouse_id=<id> scripts/deploy.sh -p <profile>
#   --verify-profile P                                OAuth profile for the app-URL checks (app proxies reject PATs);
#                                                      default: the deploy profile
#
# Order matters: the Lakebase project and the setup job come from the bundle; the setup job builds UC gold and the
# synced tables BEFORE the app first starts (its reads then hit Lakebase serving); grant_app runs again after the
# app exists (the job's own grant step is a no-op on a first install). Verification = GET / 200 and /api/health.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE="DEFAULT"
VERIFY_PROFILE=""
TARGET="demo"
CODE_ONLY=0
SKIP_FRONTEND=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    -p|--profile) PROFILE="$2"; shift 2 ;;
    -t|--target) TARGET="$2"; shift 2 ;;
    --verify-profile) VERIFY_PROFILE="$2"; shift 2 ;;
    --code-only) CODE_ONLY=1; shift ;;
    --skip-frontend) SKIP_FRONTEND=1; shift ;;
    -h|--help) sed -n 2,12p "$0"; exit 0 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
done
[[ -n "$VERIFY_PROFILE" ]] || VERIFY_PROFILE="$PROFILE"
DB="databricks -p $PROFILE"
cd "$ROOT"
# app name, catalog and warehouse come from the bundle target, so every target deploys and verifies its own objects
read -r APP CATALOG WAREHOUSE <<<"$($DB bundle validate -t "$TARGET" -o json | python3 -c '
import json, sys
v = json.load(sys.stdin)["variables"]
print(v["app_name"]["value"], v["catalog"]["value"], v["warehouse_id"]["value"])')"
echo "target $TARGET → app $APP, catalog $CATALOG, warehouse $WAREHOUSE (profile $PROFILE, verify $VERIFY_PROFILE)"
PY=(uv run -q --no-project --python 3.11
    --with databricks-sdk==0.173.0 --with pyyaml --with "psycopg[binary]==3.2.13" python)
step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

cd "$ROOT"
if [[ $SKIP_FRONTEND -eq 0 ]]; then
  step "frontend: typecheck + build into app/static"
  (cd frontend && npm run build)
fi
[[ -f app/static/index.html ]] || { echo "app/static/index.html missing — build the frontend first" >&2; exit 1; }

step "bundle deploy (-t $TARGET)"
$DB bundle deploy -t "$TARGET"

if [[ $CODE_ONLY -eq 0 ]]; then
  JOB_ID="$($DB bundle summary -t "$TARGET" -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)["resources"]["jobs"]["eit_setup"]["id"])')"
  step "setup job $JOB_ID (lakehouse → Lakebase serving → grants)"
  RUN_ID="$($DB jobs run-now "$JOB_ID" --idempotency-token "eit-setup-$(date +%Y%m%d%H%M%S)" --no-wait -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)["run_id"])')"
  echo "run $RUN_ID"
  while true; do
    STATE="$($DB jobs get-run "$RUN_ID" -o json | python3 -c 'import json,sys; s=json.load(sys.stdin)["state"]; print(s.get("life_cycle_state",""), s.get("result_state",""))')"
    echo "  $(date +%H:%M:%S) $STATE"
    case "$STATE" in
      TERMINATED\ SUCCESS*) break ;;
      TERMINATED*|INTERNAL_ERROR*|SKIPPED*) echo "setup job failed: $STATE" >&2; exit 1 ;;
    esac
    sleep 20
  done
fi

step "app deploy + start"
$DB bundle run eit_app -t "$TARGET" || echo "bundle run returned non-zero — checking the deployment state directly"
for _ in $(seq 1 60); do
  read -r APP_STATE DEP_STATE PENDING <<<"$($DB apps get "$APP" -o json | python3 -c '
import json, sys
d = json.load(sys.stdin)
print((d.get("app_status") or {}).get("state", ""), ((d.get("active_deployment") or {}).get("status") or {}).get("state", ""),
      "yes" if d.get("pending_deployment") else "no")')"
  echo "  $(date +%H:%M:%S) app=$APP_STATE deployment=$DEP_STATE pending=$PENDING"
  [[ "$APP_STATE" == "RUNNING" && "$DEP_STATE" == "SUCCEEDED" && "$PENDING" == "no" ]] && break
  sleep 10
done

if [[ $CODE_ONLY -eq 0 ]]; then
  step "grant_app (idempotent)"
  "${PY[@]}" src/setup/grant_app.py --profile "$PROFILE" --catalog "$CATALOG" --warehouse-id "$WAREHOUSE" --app-name "$APP" --mode install
fi

step "verify"
URL="$($DB apps get "$APP" -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)["url"])')"
TOKEN="$(databricks -p "$VERIFY_PROFILE" auth token -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')"
for path in / /api/health; do
  CODE="$(curl -s -o /tmp/eit_verify.out -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$URL$path")"
  echo "  GET $path → $CODE"
  [[ "$CODE" == "200" ]] || { echo "verification failed for $path" >&2; head -c 400 /tmp/eit_verify.out >&2; exit 1; }
done
python3 -c 'import json; d=json.load(open("/tmp/eit_verify.out")); print("  health:", d.get("status"), "lakebase ok:", (d.get("lakebase") or {}).get("ok"), "migrations:", (d.get("migrations") or {}).get("status"), "seed:", (d.get("seed") or {}).get("status"))'
echo
echo "App: $URL"
