# Excess Inventory Transfer — build contract (single source of truth)

Use case (Demand CoE): automate moving **excess inventory between regions** (e.g. US → Europe). Today a transfer
needs sequential sign-off by **Finance → Trade → IBP** before the stock transport order (STO) is created in SAP.
Bottlenecks: approvals routed to the wrong person (franchise routing rules) cost **8–10 days**, and approvers who need
context have no structured inline way to ask. The app gives **real-time visibility, threaded comments and
sprint-style status tracking** (board, waves, burndown).

Enterprise: **Halcyon MedTech (synthetic)**. No real company, site, product or person names. Emails use
`@halcyon-medtech.example`. Never hard-code a real email anywhere (a test greps for it).

Read with: `model/lakehouse.yml` (UC tables), `model/workflow_seed.yml` (people, routing rules, waves),
`frontend/src/lib/types.ts` (TypeScript mirror of every shape below — keep both in step).

---------------------------------------------------------------------------------------------------------------------
## 1. Architecture

| Layer | What | Where |
|---|---|---|
| Unity Catalog | bronze → silver → gold (`model/lakehouse.yml`), built by the setup job from `src/synth/generate.py` | `${catalog}.excess_inventory` |
| Lakebase serving | 5 gold tables as SNAPSHOT synced tables (read-only) | Postgres schema `excess_inventory_serving` |
| Lakebase app schema | the workflow system of record (requests, steps, comments, rules, waves, audit…) — created and owned by the app SP through startup migrations | Postgres schema `eit` (local dev: `eit_dev`) |
| App | FastAPI monolith (`app/app.py`) + React build in `app/static` | Databricks App `excess-inventory-transfer` |
| SAP | **simulated** connector: creates an STO number + goods-issue / goods-receipt events in `eit.sap_movement_order`. Labelled "SAP S/4HANA (simulated)" everywhere | app schema |

Read tiers (gold data only — opportunities, excess, lanes, baseline): **Lakebase serving → warehouse gold →
shipped snapshot** (`app/backend/data/snapshot/<table>.json`). Workflow reads come from the app schema; if it is
unreachable they degrade to a **labelled, read-only synthetic view** built in memory from the same seed
(`source: "synthetic"`) — never a 500. Writes never degrade: they fail loudly.

---------------------------------------------------------------------------------------------------------------------
## 2. Conventions (backend)

- Env prefix `EIT_` (see `app/backend/core/config.py`). Settings: `EIT_APP_NAME`, `EIT_CATALOG`, `EIT_SCHEMA`
  (default `excess_inventory`), `EIT_SERVING_SCHEMA` (default `excess_inventory_serving`), `EIT_WAREHOUSE_ID`,
  `EIT_LAKEBASE_PROJECT`, `EIT_LAKEBASE_BRANCH` (production), `EIT_LAKEBASE_ENDPOINT` (primary),
  `EIT_LAKEBASE_DATABASE` (databricks_postgres), `EIT_APP_SCHEMA` (eit), `EIT_PLATFORM_ADMINS`
  (`<deployer>,<extra>`), `EIT_ALLOW_MUTATIONS` (kiosk when false), `EIT_DEMO_PERSONAS` (default true),
  `EIT_LLM_ENDPOINT` (default `databricks-claude-sonnet-5`), `EIT_AI_ENABLED` (default true), `EIT_FORCE_TIER`,
  `EIT_PROFILE`, `EIT_LOCAL_USER`, `EIT_PORT`, `EIT_SETUP_JOB_ID`, `EIT_SKIP_MIGRATIONS`, `EIT_SKIP_SEED`.
- **Read envelope** for every data read: `{"source": "lakebase"|"warehouse"|"synthetic", "as_of": iso|null,
  "degraded_reason": str|null, "data": ...}`. Reads never 5xx (the app-level handler turns any GET crash into an
  empty synthetic envelope). Unknown ids → 404 `{detail, code:"not_found"}`.
- **Write order**: 400 `validation` → 503 `store_unavailable` | `kiosk` | `not_provisioned` → 403 `forbidden` →
  409 `version_conflict` | `invalid_transition` | `duplicate` → 2xx. Body `{detail, code, ...}`.
- Every write runs in one Lakebase transaction (`core.writes.transaction()`), locks the request row
  `SELECT … FOR UPDATE`, checks `expected_version`, bumps `version`, writes `activity_event` + `audit_trail` rows in
  the same transaction. Optional `Idempotency-Key` header on POST actions/comments: a replay returns the recorded
  response (table `action_receipt`, UNIQUE key).
- Timestamps are `timestamptz`, serialised ISO-8601 UTC with `Z`. Money is USD `numeric(14,2)` → JSON number.

### Identity and "act as" (demo personas)
- Real user = `X-Forwarded-Email` (Databricks Apps proxy). Locally `EIT_LOCAL_USER`.
- The UI can send `X-EIT-Act-As: <person email>` to act as a directory person (Finance/Trade/IBP approver,
  planner…). Honoured only when `EIT_DEMO_PERSONAS=true` **and** the email is an active `person`. The **acting
  identity** is used for permission checks and as `author`/`actor`; `real_user` is recorded next to it on every
  `activity_event`, `audit_trail` and `comment` row. Without the header the actor is the real user (who may also be
  in the directory — admins add real users as people and point rules at them).
- Roles (`eit.app_role`): `admin`, `coordinator`. Effective admins = `EIT_PLATFORM_ADMINS` (deployer first) ∪
  active grants. Personas never inherit the real user's roles **except** that an admin acting as a persona may still
  use admin-only endpoints (`/api/access/*`, reset, audit) — role checks for those use the REAL user.
  Workflow permission checks use the ACTING identity, plus: a real-user coordinator/admin may override (approve /
  reroute on someone's behalf) with a required `reason`, recorded as `override=true`.
- Persons with `function = COE` act as coordinators for workflow actions (send_to_sap, waves, reroute anything).

---------------------------------------------------------------------------------------------------------------------
## 3. Lakebase app schema `eit` (migrations in `app/backend/core/migrations.py` + `app/backend/domain/schema.py`)

```sql
person(email TEXT PK CHECK lower, display_name, title, function TEXT CHECK IN ('DEMAND','COE','FINANCE','TRADE','IBP'),
       franchise TEXT NULL, region TEXT NULL, active BOOL DEFAULT true, ooo_from DATE NULL, ooo_to DATE NULL,
       delegate_email TEXT NULL REFERENCES person, is_synthetic BOOL DEFAULT true, avatar_hue INT,
       created_at, updated_at)

routing_rule(rule_id TEXT PK, stage TEXT CHECK IN ('FINANCE','TRADE','IBP'), franchise TEXT DEFAULT '*',
       source_region TEXT DEFAULT '*', dest_region TEXT DEFAULT '*', min_value_usd NUMERIC DEFAULT 0,
       max_value_usd NUMERIC NULL, approver_email TEXT REFERENCES person, backup_email TEXT NULL REFERENCES person,
       sla_hours INT, priority INT DEFAULT 100, active BOOL DEFAULT true, notes TEXT DEFAULT '',
       version INT DEFAULT 1, updated_by TEXT, updated_at)
routing_rule_version(rule_id, version, snapshot JSONB, changed_by, real_user, changed_at, reason TEXT NOT NULL,
       PRIMARY KEY (rule_id, version))                      -- append-only

transfer_wave(wave_id TEXT PK, name, start_date DATE, end_date DATE, status TEXT CHECK IN ('PLANNED','ACTIVE','CLOSED'),
       goal TEXT, capacity_value_usd NUMERIC, capacity_requests INT, created_by, created_at, updated_at)
       UNIQUE INDEX transfer_wave_one_active ON transfer_wave ((true)) WHERE status = 'ACTIVE'

transfer_request(request_id TEXT PK  -- 'XFER-' || 5-digit sequence, e.g. XFER-10042
       title, opportunity_id TEXT NULL, sku, product_name, franchise, product_family,
       source_location, source_region, dest_location, dest_region, quantity INT CHECK > 0,
       unit_cost_usd NUMERIC, value_usd NUMERIC, freight_est_usd NUMERIC, duty_est_usd NUMERIC,
       write_off_avoided_usd NUMERIC, net_benefit_usd NUMERIC, months_to_expiry NUMERIC NULL,
       registered_in_dest BOOL DEFAULT true, export_control TEXT DEFAULT 'EAR99',
       priority TEXT CHECK IN ('LOW','MEDIUM','HIGH','CRITICAL'), need_by_date DATE NULL, justification TEXT,
       status TEXT CHECK IN ('DRAFT','IN_REVIEW','READY_FOR_SAP','SAP_POSTED','IN_TRANSIT','RECEIVED','REJECTED','CANCELLED'),
       current_stage TEXT NULL CHECK IN ('FINANCE','TRADE','IBP'), wave_id TEXT NULL REFERENCES transfer_wave,
       requester_email TEXT REFERENCES person, created_at, submitted_at NULL, approved_at NULL, completed_at NULL,
       updated_at, version INT DEFAULT 1, tags TEXT[] DEFAULT '{}')
       UNIQUE INDEX transfer_request_open_opportunity ON transfer_request (opportunity_id)
            WHERE opportunity_id IS NOT NULL AND status NOT IN ('REJECTED','CANCELLED')   -- one live request per opportunity

approval_step(step_id BIGSERIAL PK, request_id REFERENCES transfer_request ON DELETE CASCADE, stage, seq INT,
       assignee_email REFERENCES person, original_assignee_email, assigned_via TEXT CHECK IN
       ('rule','delegate_ooo','backup_inactive','fallback_queue','reroute','override'),
       rule_id NULL, rule_version NULL, routing_warnings TEXT[] DEFAULT '{}',
       status TEXT CHECK IN ('WAITING','PENDING','INFO_REQUESTED','APPROVED','REJECTED','SKIPPED'),
       sla_hours INT, activated_at NULL, sla_due_at NULL, decided_at NULL, decided_by NULL, decision_note NULL,
       override BOOL DEFAULT false, nudged_at NULL,
       UNIQUE (request_id, stage))
       UNIQUE INDEX approval_step_one_active ON approval_step (request_id) WHERE status IN ('PENDING','INFO_REQUESTED')

reroute_event(reroute_id BIGSERIAL PK, request_id, step_id, stage, from_email, to_email,
       reason_code TEXT CHECK IN ('WRONG_FRANCHISE_OWNER','WRONG_REGION','VALUE_THRESHOLD','OUT_OF_OFFICE',
                                  'APPROVER_CHANGED_ROLE','OTHER'),
       reason_text, rule_id NULL, rule_version NULL, actor, real_user, created_at,
       auto BOOL DEFAULT false)   -- auto=true: the engine corrected it at routing time (OOO / inactive / gap)

comment(comment_id BIGSERIAL PK, request_id REFERENCES transfer_request ON DELETE CASCADE,
       parent_id BIGINT NULL REFERENCES comment, thread_id BIGINT NULL,     -- root: thread_id = own id
       author_email, real_user, body TEXT CHECK length 1..4000,
       kind TEXT CHECK IN ('COMMENT','QUESTION','ANSWER','DECISION','SYSTEM'), stage TEXT NULL,
       mentions TEXT[] DEFAULT '{}', resolved BOOL DEFAULT false, resolved_by NULL, resolved_at NULL,
       created_at, edited_at NULL)

notification(notification_id BIGSERIAL PK, recipient_email, request_id NULL, kind TEXT CHECK IN
       ('ASSIGNED','MENTION','INFO_REQUESTED','INFO_PROVIDED','APPROVED','REJECTED','REROUTED','SLA_BREACH',
        'NUDGE','SAP_POSTED','RECEIVED','COMMENT'), title, body, actor_email, created_at, read_at NULL)

activity_event(event_id BIGSERIAL PK, occurred_at, request_id NULL, actor_email, real_user, kind TEXT,
       summary TEXT, payload JSONB)                                -- the live feed (/api/events)

sap_movement_order(sto_number TEXT PK  -- '45' + 8 digits
       request_id TEXT UNIQUE REFERENCES transfer_request, doc_type TEXT DEFAULT 'UB', supplying_plant, receiving_plant,
       sku, quantity, status TEXT CHECK IN ('CREATED','GOODS_ISSUED','GOODS_RECEIVED'), created_by, created_at,
       goods_issued_at NULL, goods_received_at NULL, simulated BOOL DEFAULT true, payload JSONB)

action_receipt(idempotency_key TEXT PK, request_id, action, actor, response JSONB, created_at)
audit_trail(...)  app_role(...)   -- from core (append-only audit trigger; roles admin|coordinator)
```

---------------------------------------------------------------------------------------------------------------------
## 4. Workflow state machine (`app/backend/domain/workflow.py` — the ONLY code that changes request state)

Stages in order: `FINANCE (seq 1) → TRADE (2) → IBP (3)`. Board column of a request:
`DRAFT` | `FINANCE` / `TRADE` / `IBP` (status IN_REVIEW, by current_stage) | `READY_FOR_SAP` | `EXECUTION`
(SAP_POSTED, IN_TRANSIT) | `DONE` (RECEIVED) | `CLOSED` (REJECTED, CANCELLED).

| action | allowed from | who (acting identity) | effect |
|---|---|---|---|
| `submit` | DRAFT | requester, coordinator | route all 3 stages (routing engine) → steps: FINANCE PENDING (activated now, sla_due = now + sla_hours), TRADE/IBP WAITING; status IN_REVIEW, current_stage FINANCE; auto reroute_events (auto=true) for OOO / inactive / gap; notify assignee (ASSIGNED) |
| `approve` | IN_REVIEW, step PENDING | assignee, assignee's delegate, override (coordinator/admin + reason) | step APPROVED (decided_*), next step PENDING (+notify) or, after IBP, status READY_FOR_SAP, current_stage NULL, approved_at |
| `reject` | IN_REVIEW, step PENDING or INFO_REQUESTED | same as approve; `reason` required | step REJECTED, status REJECTED, completed_at; DECISION comment; notify requester |
| `request_info` | step PENDING | same as approve; `body` required | step INFO_REQUESTED; QUESTION comment (stage-tagged, mentions requester); notify requester (INFO_REQUESTED). SLA clock pauses (sla_due_at shifts by the paused time on provide_info) |
| `provide_info` | step INFO_REQUESTED | requester, coordinator, anyone mentioned in the question; `body` required | ANSWER reply in the open QUESTION thread, thread resolved, step back to PENDING; notify assignee (INFO_PROVIDED) |
| `reroute` | step PENDING / INFO_REQUESTED | assignee, coordinator, admin; `to_email` (active person) + `reason_code` required | step assignee := to_email, assigned_via 'reroute', reroute_event (auto=false), notify new assignee (REROUTED), SYSTEM comment |
| `nudge` | step PENDING | anyone | notification NUDGE to the assignee; at most once per step per hour (409 `rate_limited`) |
| `send_to_sap` | READY_FOR_SAP | requester, coordinator | creates `sap_movement_order` (status CREATED, simulated), status SAP_POSTED; notify requester |
| `goods_issue` | SAP_POSTED | coordinator (simulated SAP event) | order GOODS_ISSUED, status IN_TRANSIT |
| `goods_receipt` | IN_TRANSIT | coordinator | order GOODS_RECEIVED, status RECEIVED, completed_at |
| `cancel` | DRAFT, IN_REVIEW, READY_FOR_SAP | requester, coordinator; `reason` | status CANCELLED, open step SKIPPED |
| `assign_wave` | any except RECEIVED, REJECTED, CANCELLED | requester, coordinator | wave_id := `wave_id` (null clears); wave must not be CLOSED |

Every action: `expected_version` required (409 `version_conflict` when stale), `invalid_transition` 409 when the
state does not allow it, 403 when the actor may not. Writes an `activity_event` (kind = action), an `audit_trail`
row, and returns the full `RequestDetail`.

SLA: `sla_due_at = activated_at + sla_hours` (calendar hours). A step is `breached` when now > sla_due_at and it is
still PENDING. `GET /api/board` and `/api/inbox` compute `sla_state`: `ok` (< 75 % used), `warning` (≥ 75 %),
`breached`, `paused` (INFO_REQUESTED), `none`.

---------------------------------------------------------------------------------------------------------------------
## 5. Routing engine (`app/backend/domain/routing.py`, pure functions + golden tests)

`resolve(request_like, rules, people, today) -> list[RouteDecision]` for FINANCE, TRADE, IBP:
1. Candidates = active rules of the stage where each of franchise / source_region / dest_region equals the
   request's value or `*`, and `min_value_usd <= value_usd < (max_value_usd or ∞)`.
2. Order: `priority ASC`, then specificity DESC (count of non-`*` dims + 1 if max_value_usd is set or
   min_value_usd > 0), then `rule_id`. Winner = first.
3. No candidate → assignee = `fallback_queue_email` (CoE lead), `assigned_via = fallback_queue`, warning `ROUTING_GAP`.
4. Top two equal on (priority, specificity) with different approvers → warning `AMBIGUOUS_RULES` (winner still first).
5. Winner's approver inactive → backup (if active) else fallback; `assigned_via = backup_inactive`, warning
   `INACTIVE_APPROVER`.
6. Chosen person out of office today (`ooo_from <= today <= ooo_to`) → their `delegate_email` (if active) else rule
   backup else fallback; `assigned_via = delegate_ooo`, warning `OUT_OF_OFFICE`.
7. SLA hours = rule.sla_hours or the stage default.

`RouteDecision = {stage, seq, assignee_email, assignee_name, assigned_via, rule_id, rule_version, sla_hours,
warnings: [{code, message}], explanation: str, candidates: [{rule_id, approver_email, priority, specificity}]}`.
The `explanation` is one plain sentence: "RR-FIN-002 (Orthopaedics · EMEA → any) → Lukas Brenner, out of office
until 18 Dec → delegate Sofia Marchetti".

Insights (`GET /api/routing/insights`) — recomputed on demand from rules + people + open steps + reroute_event:
`INACTIVE_APPROVER` (rule points at an inactive person → suggest `update_rule` approver := backup),
`OUT_OF_OFFICE` (approver away; informational, lists affected open steps), `ROUTING_GAP` (franchise × region
combination with no rule for a stage → suggest `create_rule` to the most-used approver for that franchise/stage),
`AMBIGUOUS_RULES` (suggest `deactivate_rule` for the newer/duplicate one), `REPEATED_REROUTE` (≥ 2 manual reroutes
from the same rule to the same person → suggest `update_rule` approver := that person). Applying a suggestion is a
governed write (reason required, rule version +1, audit).

---------------------------------------------------------------------------------------------------------------------
## 6. HTTP API (all under `/api`; E = read envelope)

### Platform
- `GET /health` → `{status:"ok"|"degraded", version, app_name, lakebase:{ok, latency_ms, error}, warehouse:{ok, error},
  migrations:{status, applied, error}, seed:{status, counts}, kiosk, demo_personas, ai_enabled}` (never 5xx)
- `GET /me` → `Me` (`{email, real_email, display_name, acting_as: Person|null, person: Person|null, roles, is_admin,
  is_coordinator, can_coordinate, demo_personas, kiosk}`)
- `GET /platform/resources` → `{groups:[{title, items:[{label, value, url|null}]}]}` (Where it runs; never fails)
- `GET /data-model` → ER payload (see §7)

### Reference
- `GET /reference` → E `{company, email_domain, stages:[{stage, seq, label, default_sla_hours, checks}], franchises[],
  regions[], locations:[{location_id, location_name, country, region}], reroute_reasons[], priorities[]}`
- `GET /people?function=&q=&include_inactive=` → E `Person[]`
- `POST /people {email, display_name, title, function, franchise?, region?, reason}` (admin / coordinator) → `Person`
- `PATCH /people/{email} {title?, active?, ooo_from?, ooo_to?, delegate_email?, reason}` (self for own OOO/delegate;
  admin / coordinator for anyone) → `Person`

### Lakehouse (3-tier)
- `GET /opportunities?franchise&source_region&dest_region&q&limit` → E `{rows: Opportunity[], totals:{count, value_usd,
  net_benefit_usd, write_off_avoided_usd}}` — each row carries `request_id`/`request_status` when a live request
  exists (best-effort join with the app schema; null otherwise)
- `GET /excess?franchise&region&risk&limit` → E `{rows: ExcessPosition[], totals:{positions, excess_value_usd, expiry_risk_value_usd}}`
- `GET /lanes` → E `Lane[]`
- `GET /baseline` → E `{monthly: CycleMonth[], causes: MisrouteCause[], summary:{requests, avg_cycle_days, p90_cycle_days,
  misroute_rate, misroute_delay_days, expired_value_usd}}`

### Workflow
- `GET /overview` → E `Overview` = `{kpis:{open_requests, in_review_value_usd, ready_for_sap, in_execution,
  completed_30d, avg_cycle_days_app, legacy_avg_cycle_days, sla_breaches, info_requests_open, auto_corrections,
  manual_reroutes, net_benefit_in_flight_usd}, funnel:[{column, label, count, value_usd}],
  stage_aging:[{stage, open, avg_hours_in_stage, breached}], cycle_trend:[{month, legacy_avg_days, app_avg_days|null}],
  lanes: Lane[], recent_activity: ActivityEvent[] (10), top_opportunities: Opportunity[] (5)}`
- `GET /board?wave_id&franchise&region&mine&q` → E `{columns: BoardColumn[], totals:{count, value_usd}}`,
  `BoardColumn = {id, label, stage|null, cards: BoardCard[], count, value_usd}`; `mine=true` = cards where the
  acting identity is requester or current assignee
- `GET /requests?status&stage&assignee&q&limit` → E `RequestSummary[]`
- `GET /requests/{id}` → E `RequestDetail` (404 unknown)
- `POST /requests {opportunity_id?, sku?, source_location?, dest_location?, quantity?, title?, justification,
  priority, need_by_date?, wave_id?, submit?}` → `RequestDetail` (201). From an opportunity every field is copied from
  gold (quantity may be lowered; value/benefit pro-rated). Manual: sku + source + dest + quantity required, costs from
  gold excess/material data via the tiered reader (snapshot as last resort). `submit: true` submits in the same call.
  409 `duplicate` when the opportunity already has a live request.
- `PATCH /requests/{id} {expected_version, title?, quantity?, justification?, priority?, need_by_date?}` (DRAFT only)
- `POST /routing/preview {franchise, source_region, dest_region, value_usd}` → `{decisions: RouteDecision[],
  source:"lakebase"|"synthetic"}`
- `POST /requests/{id}/actions {action, expected_version, note?, reason?, body?, to_email?, reason_code?, wave_id?}`
  (header `Idempotency-Key` optional) → `RequestDetail`
- `POST /requests/{id}/comments {body, parent_id?, kind?: "COMMENT"|"QUESTION", stage?}` → `Comment` (201).
  Mentions = every `@handle` where handle is a person's email local part (`@sofia.marchetti`) or full email;
  each mentioned person gets a MENTION notification; the requester and current assignee get COMMENT.
- `PATCH /comments/{id} {body?, resolved?}` → `Comment` (body: author only; resolved: thread root only — requester,
  assignee, the root's author, coordinator)
- `POST /requests/{id}/presence` → `{viewers:[{email, display_name, since}]}` (in-memory, TTL 30 s, single process)
- `POST /requests/{id}/brief` → `{markdown, source:"llm"|"rules", model|null, generated_at}` — context brief for an
  approver: what/why/value, open questions, routing notes, risks (registration, export class, expiry). LLM via the
  serving endpoint with a strict 20 s timeout; deterministic rules brief otherwise. Read-only — never writes state.
- `GET /events?since=<event_id>&limit=100` → `{cursor, events: ActivityEvent[], degraded_reason|null}` (not an
  envelope; `since` omitted = the latest 20). Frontend polls every 4 s while the tab is visible.
- `GET /inbox` → E `{approvals: InboxItem[], info_requests: InboxItem[], mentions: Notification[], counts:{approvals,
  info_requests, mentions, breached}}` for the acting identity
- `GET /notifications?unread_only=` → E `{items: Notification[], unread}`; `POST /notifications/read {ids?, all?}`

### Waves (sprints)
- `GET /waves` → E `WaveSummary[]`
- `GET /waves/{id}` → E `{wave: WaveSummary, requests: RequestSummary[], backlog: RequestSummary[],
  burndown:[{date, remaining_requests, remaining_value_usd, ideal_requests}], velocity:[{wave_id, name,
  completed_requests, completed_value_usd}]}`
- `POST /waves {name, start_date, end_date, goal, capacity_value_usd, capacity_requests}` (coordinator) → `WaveSummary`
- `PATCH /waves/{id} {status?, goal?, capacity_value_usd?, capacity_requests?, reason?}` (coordinator; activating
  closes nothing implicitly — 409 when another wave is ACTIVE)

### Routing administration
- `GET /routing/rules?stage=` → E `{rules: RoutingRule[], coverage: {FINANCE|TRADE|IBP: CoverageCell[]}}` —
  coverage resolves a probe request (value $100k) for every franchise × region (FINANCE: source region; TRADE: dest
  region with franchise *; IBP: dest region) → `{franchise, region, assignee_email, assignee_name, rule_id, warnings[]}`
- `POST /routing/rules {...RoutingRule fields, reason}` (admin / coordinator) → `RoutingRule`
- `PUT /routing/rules/{rule_id} {...fields, expected_version, reason}` → `RoutingRule`
- `GET /routing/rules/{rule_id}/history` → E `RuleVersion[]`
- `GET /routing/insights` → E `{insights: Insight[], reroutes: RerouteEvent[], legacy_causes: MisrouteCause[]}`
- `POST /routing/insights/apply {insight_id, reason}` → `{applied: RoutingRule, insight_id}` (409 if no longer valid)

### Admin
- `GET /access/admins` → `{admins:[{email, source:"deployer"|"bootstrap"|"granted", granted_by, granted_at, reason,
  removable}], coordinators:[same], store:{ok, error}}` (admin)
- `POST /access/roles {email, role:"admin"|"coordinator", reason}`; `POST /access/roles/revoke {email, role, reason}`
  (admin; any email domain allowed; bootstrap admins and the last admin cannot be revoked → 409)
- `GET /access/workspace-users?q=` → `{users:[{email, display_name}], source:"scim"|"none", reason|null}` (admin)
- `POST /admin/reset-demo {reason}` (admin) → `{ok, counts}` — deletes and re-seeds ONLY the app schema's demo
  data (people/rules/waves/requests…; never app_role or audit_trail), relative to today
- `GET /audit?limit&entity_type&entity_id` → E `AuditRow[]` (admin / coordinator)

---------------------------------------------------------------------------------------------------------------------
## 7. Data model payload (`GET /data-model`, for the ER explorer — er-data-model skill)

`{schemas:[...], tables:[{name, schema, layer:"bronze"|"silver"|"gold"|"lakebase_serving"|"lakebase_app",
comment, primary_key:[...], columns:[{name, type, comment, pk, fk}]}], domains:[{name, description, tables:[...]}],
relationships:[{from:"table.col", to:"table.col", label}], primary_keys:{table:[cols]},
architecture:{nodes:[{id, label, kind:"external"|"uc"|"lakebase"|"app"|"ml", lane, sublabel}], edges:[{from, to,
label}]}}` — built from `model/lakehouse.yml` (copied into `app/backend/model/`) + the app-schema DDL. Every table
in exactly one domain: Network & product · Inventory & opportunities · Legacy baseline · Transfer workflow ·
Collaboration · Routing & governance · Planning waves · Execution (SAP). External systems outside the boundary:
"SAP S/4HANA (ERP)", "Demand planning (IBP)", "Logistics rate card".

---------------------------------------------------------------------------------------------------------------------
## 8. Seed (`app/backend/domain/seed.py`) — first start (empty schema) and Admin › Reset demo

People, rules and waves from `model/workflow_seed.yml` (copied into `app/backend/model/`). Requests: **38** built
from the snapshot opportunities (`app/backend/data/snapshot/gold_transfer_opportunity.json`) plus 2 manual ones, with
timestamps relative to now, spread over the board: DRAFT 4 · FINANCE 7 · TRADE 6 · IBP 5 · READY_FOR_SAP 4 ·
EXECUTION 4 (2 SAP_POSTED, 2 IN_TRANSIT) · DONE 5 · CLOSED 3 (2 REJECTED, 1 CANCELLED). Must include:
an Orthopaedics EMEA-sourced request in FINANCE assigned to Sofia via OOO delegation; a Cardiovascular EMEA-sourced
one backed up from inactive Henrik to Priya; a manual **Vision BR-CPS → US-IND** request in FINANCE on the CoE
fallback queue (ROUTING_GAP); a Surgery → EMEA request in IBP with AMBIGUOUS_RULES; a ≥ $400k request at FINANCE
with Elena (VP); one FINANCE step **breached** SLA and one at **warning**; one step INFO_REQUESTED with an open
QUESTION thread; the unregistered OPP-0034 (US-MEM → JP-OSA) REJECTED at TRADE with a DECISION comment; 3–4 manual
historical reroutes (two of them the same rule → same person so a REPEATED_REROUTE insight appears).
At least 25 comments in 12+ threads, with @mentions, answers and resolved threads, in a realistic business voice.
DONE requests show app cycle times of 1.5–4 days (submitted → approved). Waves: 1 CLOSED, 1 ACTIVE, 2 PLANNED;
~60 % of open requests in the ACTIVE wave, the rest in backlog/planned. `activity_event` back-filled so the feed and
burndown look real. STO numbers `45` + 8 digits.
