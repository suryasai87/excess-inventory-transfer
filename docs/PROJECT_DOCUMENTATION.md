# Excess Inventory Transfer — project documentation

## 1. The use case

A Demand Center of Excellence moves **excess inventory between regional locations**, for example from US
distribution centers into European hubs. A move is an inter-company stock transport order (STO), so it needs
sequential approval before anyone touches SAP:

1. **Finance** — the P&L owner of the shipping franchise and region (transfer price, margin, write-off).
2. **Trade compliance** — the importing region (product registration, HS code, export class, incoterms).
3. **IBP** — the planner of the receiving franchise and region (supply and demand at both ends, inbound POs).

Then the STO is created in SAP, goods are issued, shipped and received.

Two bottlenecks drive the cost:

| Bottleneck | Legacy impact (synthetic baseline, 18 months) | What the app does |
|---|---|---|
| **Routing errors** — requests go to the wrong approver under franchise routing rules | 9.2 days average submission → decision, p90 ≈ 12.6 days; 25.5 % of requests misrouted at least once, ~3 days lost each | A deterministic, business-authored routing engine with a routing preview before submit, automatic delegate / backup / fallback handling and rule-fix insights |
| **No asynchronous collaboration** — approvers needing context fall back to email | 0–3 email "info loops" per request, ~1 day each | Threaded comments with @mentions and structured "request info" questions that pause the SLA clock and resume it on answer |

Plus **real-time visibility** (live feed every 4 s, presence, notifications) and **sprint-style tracking**
(Kanban board, two-week transfer waves with capacity, burndown and velocity).

Enterprise: **Halcyon MedTech (synthetic)** — five franchises (Orthopaedics, Surgery, Cardiovascular,
Neurovascular, Vision), 12 distribution centers in NA / EMEA / APAC / LATAM, 52 SKUs, 27 synthetic people
(`@halcyon-medtech.example`). **SAP is simulated** and labelled as such on every screen.

## 2. Architecture

| Layer | Objects | Built by |
|---|---|---|
| Sources (outside the platform, synthetic) | SAP S/4HANA plant + material master, stock by batch, IBP consensus forecast, product registrations, logistics rate card, legacy transfer history | `src/synth/generate.py` (stdlib only, seed 20261207 — identical on a laptop and on serverless) |
| Unity Catalog `main.excess_inventory` | 7 bronze, 2 silver, 5 gold tables with table + column comments and `eit.*` table properties | setup job task `build_lakehouse` (Statement Execution API) |
| Lakebase serving `excess_inventory_serving` | the 5 gold tables as SNAPSHOT synced tables (read-only) | setup job task `lakebase_sync` (row-count parity check) |
| Lakebase app schema `eit` | person, routing_rule (+ append-only versions), transfer_wave, transfer_request, approval_step, reroute_event, comment, notification, activity_event, sap_movement_order, action_receipt, audit_trail, app_role | app startup migrations, run as the app service principal (which owns the schema) |
| Databricks App `excess-inventory-transfer` | FastAPI monolith + React build | `scripts/deploy.sh` (bundle) |

**Read tiers.** Gold reads go Lakebase serving → SQL warehouse → shipped snapshot
(`app/backend/data/snapshot/*.json`, the same generator output). Workflow reads come from the app schema and degrade
to a labelled, read-only synthetic view built from the seed. Reads never answer 5xx; every page shows a source pill.
Writes fail loudly in the order 400 validation → 503 store / kiosk → 403 forbidden → 409 conflict.

**Governed writes.** `app/backend/domain/workflow.py` is the only code that changes a request's state. Every
action locks the request (`SELECT … FOR UPDATE`), checks `expected_version` (409 on drift), checks permissions for
the acting identity, and writes the state change, an `activity_event`, an `audit_trail` row and notifications in
the same transaction. An `Idempotency-Key` header makes retries return the recorded response (`action_receipt`).
Partial unique indexes enforce one active approval step per request, one live request per opportunity and one
active wave.

## 3. Routing engine

`app/backend/domain/routing.py` resolves each stage from `routing_rule`:

1. candidates = active rules of the stage whose franchise / source region / destination region match (`*` = any)
   and whose value band contains the request value;
2. order by `priority` ASC, then specificity DESC (non-wildcard dimensions + 1 for a bounded value band), then rule id;
3. no candidate → the Demand CoE fallback queue (`ROUTING_GAP`);
4. a tie on priority + specificity with different approvers → `AMBIGUOUS_RULES` (the first still wins);
5. inactive approver → the rule's backup (`INACTIVE_APPROVER`);
6. approver out of office today → their delegate (`OUT_OF_OFFICE`).

The planted rules (`model/workflow_seed.yml`) reproduce the four legacy misroute causes, and the engine catches each:

| Legacy cause (share of misroutes) | Planted trap | Engine behaviour |
|---|---|---|
| Wrong franchise owner | franchise × region rules for all 5 franchises | routing preview shows the three approvers before submit |
| Approver changed role | RR-FIN-010 still points at Henrik Olsen (inactive) | routed to backup Priya Raman + `INACTIVE_APPROVER` insight proposing the rule fix |
| Out of office | Lukas Brenner away (relative dates) | routed to delegate Sofia Marchetti, recorded as an automatic reroute |
| Value threshold | RR-FIN-020: ≥ $400k needs the VP Finance (priority 10) | Elena Kovacs approves high-value moves |
| (coverage) | no Finance rule for Vision shipped from LATAM | CoE fallback queue + `ROUTING_GAP` insight proposing a rule |
| (overlap) | RR-IBP-005 and RR-IBP-006 both claim Surgery → EMEA | `AMBIGUOUS_RULES` insight proposing to deactivate one |

Rule edits are versioned (append-only history), need a reason, and are limited to admins and coordinators.
Insights only **propose**; a person applies the fix.

## 4. Identity, roles and demo personas

- The signed-in user comes from `X-Forwarded-Email` (Databricks Apps proxy).
- The deployer is an admin automatically (`EIT_PLATFORM_ADMINS` = deployer + optional extras). Admins grant
  **admin** or **coordinator** to any email inside the app (Admin page, workspace-user picker, reason required).
  The last admin and bootstrap admins can't be revoked.
- **Demo personas:** with `EIT_DEMO_PERSONAS=true` (the default for this synthetic demo) the navbar's **Act as** sends
  `X-EIT-Act-As`, and the app treats the caller as that directory person for workflow checks. The real user is
  recorded next to the persona on every activity, comment and audit row. Admin-only endpoints always check the
  real user. **Any signed-in user can act as any synthetic approver** — right for a demo, wrong for production:
  a real rollout sets `EIT_DEMO_PERSONAS=false` and adds the real approvers to the directory (Admin › People),
  then points the rules at them.

## 5. Pages

| Page | Highlights |
|---|---|
| How It Works | animated three-lane flow (data, workflow, collaboration), legacy baseline → fix mapping, Where it runs |
| Command Center | KPIs (app vs legacy cycle time, SLA breaches, auto-corrections), funnel, stage aging, trends, live feed |
| Transfer Board | Kanban with filters in the URL, swimlanes, governed drag-to-approve, live card flashes |
| Request drawer / page | stepper with routing reasons, server-computed actions, conversation, presence, context brief, SAP (simulated) |
| My Inbox | approvals by SLA, info requests, mentions for the acting identity |
| Excess Inventory | recommended moves, excess positions, lane grid (3-tier source) |
| Transfer Waves | capacity, burndown, velocity, drag from backlog |
| Routing Rules | rules (versioned edits), coverage matrix, insights with apply, "who approves this?" tester |
| Data Model (ER) | Architecture → Domains → Entities → Columns, SVG / PNG export |
| Admin | admins / coordinators, people (out of office, delegates), reset demo, audit trail, health |

The **context brief** (`POST /api/requests/{id}/brief`) asks `databricks-claude-sonnet-5` for a summary of a request
for its approver: what and why, open questions, routing notes, risks. It is read-only, has a 20 s timeout, and falls
back to a deterministic rules brief.

## 6. Deploy and run

```bash
scripts/deploy.sh --verify-profile DEFAULT
                                  # UI build → bundle deploy → setup job → app deploy → grant_app → verify 200
scripts/deploy.sh --code-only     # skip the setup job
scripts/deploy.sh -t hosted -p DEFAULT   # the first workspace (<your-workspace>)
scripts/run_local.sh              # backend on :8050 (app schema eit_dev — never eit locally)
```

The setup job (`excess-inventory-transfer-setup`) runs `build_lakehouse → lakebase_sync → grant_app` on serverless
(environment 5). The app's `postgres` resource creates the service principal's `LAKEBASE_OAUTH_V1` role; the SP
creates and owns schema `eit` on first start and seeds it when empty. Admin › Reset demo re-seeds relative to today
(it never touches admins or the audit trail).

## 7. Tests

| Suite | Count | What |
|---|---|---|
| `tests/data` + `tests/setup` | 45 | generator determinism, contract columns/types/PKs, planted stories, snapshot + model-copy drift, SQL literals, synced-table freshness logic, grant plans |
| `tests/backend` (real PostgreSQL 15 per run) | 86 | routing golden vectors for every trap, every workflow action and illegal transition, 403 / 409 / idempotent replay, SLA pause / resume / breach sweep, comments + mentions, insights apply, seed shape, act-as rules, store-down reads → synthetic 200 and writes → 503, kiosk, data-model coverage, response keys = `types.ts` (~40 shapes), no real emails |
| `frontend` vitest | 148 | every page: fixtures, empty / error / synthetic states, request bodies + Idempotency-Key headers, drag-and-drop gating, ER levels + exports |
| `tests/ui/e2e.py` (deployed app) | see §8 | every page in Chrome + a full API lifecycle across personas |

## 8. Run results

### 2026-12-10 — moved to <your-workspace> (live)

| Check | Result |
|---|---|
| `scripts/deploy.sh -t fevm` from scratch | new Lakebase project, setup job SUCCESS in the workspace (14 UC tables, 5 synced tables, grants), app RUNNING, `GET /` 200, `/api/health` ok (Lakebase ok, schema `eit` created and owned by the new app SP, seeded) |
| `tests/ui/e2e.py --require-source lakebase` | **28/28** on <your-app-url> |
| Where it runs | every link built from the new workspace host, catalog, project, job and warehouse — nothing hard-coded |
| Demo state | Admin › Reset demo → 38 requests (4/7/6/5/4/4/5/3) |
| <your-workspace> | app `excess-inventory-transfer` deleted after the move (data objects kept) |

### 2026-12-09 — first deployment on <your-workspace>

| Check | Result |
|---|---|
| `build_lakehouse` (laptop, then the setup job) | 14 tables, row counts = generator, planted stories hold |
| `lakebase_sync` | 5 SNAPSHOT synced tables ONLINE in 45 s, Postgres rows = UC rows for all 5 |
| `grant_app` | USE CATALOG, USE SCHEMA + SELECT on both schemas, LAKEBASE_OAUTH_V1 role, SELECT on the serving schema |
| `scripts/deploy.sh` (full, setup job in the workspace) | app RUNNING, `GET /` 200, `/api/health` ok, Lakebase ok, migrations ok (schema `eit` created and owned by the app SP), seeded |
| Offline suites | data + setup 45/45, backend 86/86, frontend vitest 148/148, `tsc` clean, production build ok |
| `tests/ui/e2e.py --require-source lakebase` on the deployed app | **28/28**: 9 pages (no ErrorBoundary, no page errors, no API 5xx, Lakebase source pill, story marker), a full lifecycle across 7 personas (create → preview → submit → @mention → info request / answer → 3 approvals with idempotent replay → simulated STO → goods issue → receipt), 400 `reason_required` for a CoE override without a reason, 403 for a non-approver, 409 for a stale version, and the request page showing the thread and the SAP order |
| Demo state after the run | Admin › Reset demo → 38 requests (Draft 4 · Finance 7 · Trade 6 · IBP 5 · Ready 4 · Execution 4 · Received 5 · Closed 3), 32 comments, 8 reroutes; app cycle 2.3 d vs legacy 9.2 d |

### Found and fixed

| Found | Fix |
|---|---|
| A backend smoke script ran a write without pinning the local schema, so the developer's user created the production app schema `eit` (it must belong to the app SP) | Checked it was empty and dropped it before the first deploy; `core/migrations.py` now refuses to create `eit` unless running on Databricks Apps (test-covered) and `run_local.sh` refuses it too |
| The seeded active wave held ~20 requests against a capacity of 12 | Seed capacity raised to 22 requests / $4.5M |
| `PriorityBadge` / `SlaBadge` threw on values outside their unions | Guarded in the shared component |
| Avatar initials were low-contrast on the light theme | Lightness token `--avatar-l` per theme |
| e2e expected 403 for a CoE persona approving someone else's step | By design that is an override that needs a reason (400 `reason_required`); the test now checks both the override rule and a true non-approver (403) |

### Not done (on request)

- No separate `ci` fresh-install target: the hosted install itself ran from scratch (new Lakebase project, schema created by the
  app SP on first start, seed on an empty schema).
- Nothing is committed or pushed to GitHub yet.
