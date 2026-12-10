# Excess Inventory Transfer

A Databricks App on Lakebase for a Demand CoE that moves **excess inventory between regions** (for example, US →
Europe). Every move needs sequential sign-off by **Finance → Trade compliance → IBP** before the stock transport
order is created in SAP.

The app tackles the two bottlenecks of the current process:

- **Routing errors.** Approval requests go to the wrong person under the franchise routing rules, which costs 8–10
  days. A deterministic, business-authored routing engine replaces guesswork. It handles franchise × region × value
  band, rule priority, out-of-office delegates, backups for approvers who changed roles, and a CoE fallback queue. It
  shows a routing preview before a request is submitted, and its insights propose rule fixes that a person approves.
- **No asynchronous collaboration.** Threaded comments with @mentions and structured "request info" questions sit
  inline on each request. A question pauses the SLA clock instead of starting an email loop.

Requests, steps and comments update live. Status is tracked the way sprint tools do it: a Kanban board,
two-week transfer waves with burndown and velocity, and an inbox per approver.

Enterprise: **Halcyon MedTech (synthetic)**. All data, people and products are synthetic. **SAP is simulated**: the
app creates an STO number and goods-issue / goods-receipt events in Lakebase and labels them as simulated
everywhere.

| | |
|---|---|
| App | <your-app-url> (<your-workspace>) |
| Contract | [CONTRACT.md](CONTRACT.md) (schema, state machine, routing engine, API) |

## What's inside

| Page | What it does |
|---|---|
| How It Works | Animated architecture (data → workflow → collaboration lanes), the legacy 8–10 day baseline and how each misroute cause is removed, and **Where it runs** (deep links to every resource) |
| Command Center | Live KPIs (open value, app vs legacy cycle time, SLA breaches, auto-corrected routings), funnel, stage aging, cycle-time trend, lanes, activity feed |
| Transfer Board | Sprint-style Kanban: Draft → Finance → Trade → IBP → Ready for SAP → In SAP/transit → Received. Drag a card to the next column to approve (governed), with live updates |
| Request drawer | Approval stepper with routing reasons, actions from the server's `allowed_actions`, threaded conversation with @mentions and info requests, presence, AI / rules context brief, SAP (simulated) order |
| My Inbox | Approvals sorted by SLA, open info requests, mentions — for whoever you **act as** |
| Excess Inventory | Recommended cross-region moves from Unity Catalog gold (score, net benefit, expiry, registration), excess positions, lanes |
| Transfer Waves | Two-week planning cycles: capacity, burndown, velocity, drag from backlog into a wave |
| Routing Rules | Rules (versioned, reason required), coverage matrix, insights with one-click governed fixes, "who approves this?" tester |
| Data Model (ER) | Architecture → Domains → Entities → Columns explorer, SVG / PNG export |
| Admin | Delegate admin / coordinator to any user, people directory (out of office, delegates), reset demo, audit trail, health |

## Architecture

```
SAP stock · IBP forecast · rate card (synthetic)  ──►  Unity Catalog  bronze → silver → gold
                                                                     │  SNAPSHOT synced tables
                                                                     ▼
                         Lakebase (Postgres)  excess_inventory_serving (gold, read-only)
                                              eit  (workflow system of record: requests, steps, comments,
                                                    rules, waves, notifications, activity, audit)
                                                                     ▲
                         Databricks App  FastAPI + React  ───────────┘   SAP STO (simulated)
```

Reads of gold data fall back from **Lakebase serving → SQL warehouse → shipped snapshot**, and workflow reads
degrade to a labelled read-only synthetic view, so no page ever crashes. Writes fail loudly in the order
400 → 503 → 403 → 409. Every page shows a source pill.

## Quick start

```bash
scripts/deploy.sh --verify-profile DEFAULT   # full: UI → bundle → setup job → app → grants → verify
scripts/deploy.sh --code-only      # UI + app code only
scripts/run_local.sh               # backend on :8050 against the workspace (app schema eit_dev)
cd frontend && npm run dev         # UI on :5180, proxies /api to :8050
```

## Layout

| Path | What |
|---|---|
| `app/` | Databricks App source: `app.py`, `backend/` (core, domain, governance, routers), `static/` (built UI) |
| `frontend/` | React 19 + Vite + TypeScript + Tailwind v4 tokens + framer-motion + recharts |
| `src/synth/generate.py` | Deterministic synthetic lakehouse (stdlib only) |
| `src/setup/` | Setup job tasks: `build_lakehouse.py`, `lakebase_sync.py`, `grant_app.py` |
| `model/` | `lakehouse.yml` (UC contract) and `workflow_seed.yml` (people, routing rules, waves) |
| `databricks.yml`, `resources/` | Declarative Automation Bundle: Lakebase project, setup job, app |
| `tests/` | `data/`, `setup/`, `backend/` (pytest, real local Postgres), `ui/e2e.py` (Playwright on the deployed app) |
