# Excess Inventory Transfer — project memory

Demand CoE use case: automate cross-region moves of excess inventory (e.g. US → Europe) through sequential
**Finance → Trade → IBP** approval and SAP execution, fixing misrouted approvals (8–10 day delays) and the lack of
inline, asynchronous context with a deterministic routing engine, threaded comments, real-time updates and a
sprint-style board + transfer waves. Databricks App + Lakebase. Enterprise: "Halcyon MedTech (synthetic)".

## Contracts (single source of truth — read these first)
- `CONTRACT.md` — architecture, Lakebase app schema, workflow state machine, routing engine, every API endpoint.
- `frontend/src/lib/types.ts` — TypeScript mirror of every API shape (backend responses MUST match it).
- `model/lakehouse.yml` — UC bronze/silver/gold tables (generator output, comments, synced tables, ER).
- `model/workflow_seed.yml` — people, routing rules (with planted traps), waves.
`app/backend/model/` holds copies of both YAMLs (Apps deploy only `app/`); a drift test keeps them equal.

## Layout and ownership (parallel build — stay inside your area)
| Path | Owner |
|---|---|
| `CONTRACT.md`, `CLAUDE.md`, `model/`, `src/`, `databricks.yml`, `resources/`, `scripts/export_snapshot.py`, `scripts/deploy.sh`, `tests/data/`, `tests/setup/`, `docs/`, `README.md` | lead |
| `app/` (except `app/static`, built by the frontend), `tests/backend/`, `scripts/run_local.sh`, `scripts/test_backend.sh` | backend |
| `frontend/src/pages/{board,request,inbox}/`, `frontend/src/features/requests/` | FE-A (workflow) |
| `frontend/src/pages/{how-it-works,command-center,opportunities,waves}/` | FE-B (story & planning) |
| `frontend/src/pages/{routing,data-model,admin}/`, `frontend/src/modules/datamodel/` | FE-C (govern) |
| `frontend/src/{components,shell,context,lib,hooks,test}/`, `frontend/*.json|*.ts|index.html` | lead — tracks may ADD new files under `components/` but must not edit existing shared files; write needed changes to `frontend/REQUESTS.md` |

## Workspace
- Any Databricks workspace with Databricks Apps, Lakebase (autoscale) and serverless jobs. Bundle target `demo`; pass
  `catalog` (must exist) and `warehouse_id` as bundle variables (`BUNDLE_VAR_catalog`, `BUNDLE_VAR_warehouse_id`).
- UC schemas `excess_inventory` (+ `excess_inventory_serving`), Lakebase project `excess-inventory-transfer` (app schema
  `eit`; local dev `eit_dev`), app `excess-inventory-transfer`.
- Python tests: `uv run --no-project --python 3.11 --with-requirements app/requirements.txt --with pytest --with httpx python -m pytest …`

## House rules
- Modern stack: React 19 + Vite + TS + Tailwind v4 HSL tokens + framer-motion + recharts; FastAPI monolith serves `app/static`.
- How It Works first in the sidebar (animated dots flow + Where it runs). ER explorer on the Data Model page.
- Never crash: gold reads Lakebase serving → warehouse → shipped snapshot; workflow reads degrade to a labelled
  read-only synthetic view; reads never 5xx; source pill on every page. Writes fail loudly 400 → 503 → 403 → 409.
- Deployer is admin automatically; admins grant admin / coordinator to any email in-app; never hard-code a real email.
- SAP is SIMULATED — always labelled. No real company/person/product names.
- Bind `$DATABRICKS_APP_PORT`. Never chain `tests | tail && commit` (pipes hide failures).

## Traps (inherited — do not rediscover)
- The app SP must CREATE and OWN the app schema `eit` (startup migrations). Local runs use `EIT_APP_SCHEMA=eit_dev`, never `eit`.
- App SP connects to Lakebase only as a LAKEBASE_OAUTH_V1 identity role (the app `postgres` resource creates it on the bound branch).
- Lakebase synced tables are read-only in Postgres; SNAPSHOT synced tables do not re-sync on re-create — trigger their pipeline.
- psycopg: `%` in SQL text must be doubled when params are passed; pool `check=ConnectionPool.check_connection` (scale-to-zero).
- `useEffect(() => el.scrollIntoView(...))` (expression body) blanks the app in Chrome — always use a block body.
- vitest: render providers via RTL `wrapper` (rerender keeps state); polyfills live in `src/test/setup.ts`.
- Databricks Apps rejects empty env values — use the sentinel `none`.
- Serverless job tasks report `sys.exit(0)` as FAILED — exit only on error.
