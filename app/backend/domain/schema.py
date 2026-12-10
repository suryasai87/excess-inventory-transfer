"""Lakebase app schema (``EIT_APP_SCHEMA``, default ``eit``) — the workflow system of record (CONTRACT §3).

Registered with ``core.migrations`` at import time (additive, idempotent). Guards enforced by Postgres itself:

* ``approval_step_one_active``           at most one PENDING / INFO_REQUESTED step per request
* ``transfer_request_open_opportunity``  one live (not rejected / cancelled) request per gold opportunity
* ``transfer_wave_one_active``           at most one ACTIVE wave
* ``routing_rule_version_append_only``   rule history can never be edited or deleted
* sequences ``transfer_request_seq`` (``XFER-1xxxx``) and ``sap_sto_seq`` (STO ``45`` + 8 digits)

``APP_TABLES`` documents every column (type + comment + key) for the ER explorer; a test checks it against the
real catalog after the migrations ran, so the documentation can never drift from the DDL.

Deviation from CONTRACT §3 (additive): ``approval_step.sla_paused_at`` records when an info request paused the SLA
clock (``provide_info`` shifts ``sla_due_at`` by the paused time), and ``audit_trail.real_user`` records the
signed-in user next to the acting identity.
"""
from __future__ import annotations

from backend.core import migrations

DDL_TABLES = r"""
CREATE TABLE IF NOT EXISTS {app_schema}.person (
    email          TEXT PRIMARY KEY,
    display_name   TEXT NOT NULL,
    title          TEXT NOT NULL DEFAULT '',
    function       TEXT NOT NULL,
    franchise      TEXT,
    region         TEXT,
    active         BOOLEAN NOT NULL DEFAULT true,
    ooo_from       DATE,
    ooo_to         DATE,
    delegate_email TEXT,
    is_synthetic   BOOLEAN NOT NULL DEFAULT true,
    avatar_hue     INT NOT NULL DEFAULT 210,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT person_email_lower_chk CHECK (email = lower(email) AND position('@' IN email) > 1),
    CONSTRAINT person_function_chk CHECK (function IN ('DEMAND', 'COE', 'FINANCE', 'TRADE', 'IBP')),
    CONSTRAINT person_ooo_chk CHECK (ooo_from IS NULL OR ooo_to IS NULL OR ooo_from <= ooo_to),
    CONSTRAINT person_delegate_self_chk CHECK (delegate_email IS NULL OR delegate_email <> email),
    CONSTRAINT person_hue_chk CHECK (avatar_hue BETWEEN 0 AND 359),
    CONSTRAINT person_delegate_fk FOREIGN KEY (delegate_email) REFERENCES {app_schema}.person (email)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS {app_schema}.routing_rule (
    rule_id        TEXT PRIMARY KEY,
    stage          TEXT NOT NULL,
    franchise      TEXT NOT NULL DEFAULT '*',
    source_region  TEXT NOT NULL DEFAULT '*',
    dest_region    TEXT NOT NULL DEFAULT '*',
    min_value_usd  NUMERIC(14, 2) NOT NULL DEFAULT 0,
    max_value_usd  NUMERIC(14, 2),
    approver_email TEXT NOT NULL CONSTRAINT routing_rule_approver_fk REFERENCES {app_schema}.person (email),
    backup_email   TEXT CONSTRAINT routing_rule_backup_fk REFERENCES {app_schema}.person (email),
    sla_hours      INT,
    priority       INT NOT NULL DEFAULT 100,
    active         BOOLEAN NOT NULL DEFAULT true,
    notes          TEXT NOT NULL DEFAULT '',
    version        INT NOT NULL DEFAULT 1,
    updated_by     TEXT,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT routing_rule_id_chk CHECK (rule_id ~ '^RR-[A-Z]{3}-[0-9]{3}$'),
    CONSTRAINT routing_rule_stage_chk CHECK (stage IN ('FINANCE', 'TRADE', 'IBP')),
    CONSTRAINT routing_rule_value_chk CHECK (min_value_usd >= 0 AND (max_value_usd IS NULL OR max_value_usd > min_value_usd)),
    CONSTRAINT routing_rule_sla_chk CHECK (sla_hours IS NULL OR sla_hours BETWEEN 1 AND 720),
    CONSTRAINT routing_rule_version_chk CHECK (version >= 1),
    CONSTRAINT routing_rule_backup_chk CHECK (backup_email IS NULL OR backup_email <> approver_email)
);
CREATE INDEX IF NOT EXISTS routing_rule_stage_idx ON {app_schema}.routing_rule (stage, active, priority);

CREATE TABLE IF NOT EXISTS {app_schema}.routing_rule_version (
    rule_id    TEXT NOT NULL,
    version    INT NOT NULL,
    snapshot   JSONB NOT NULL,
    changed_by TEXT NOT NULL,
    real_user  TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reason     TEXT NOT NULL,
    CONSTRAINT routing_rule_version_pk PRIMARY KEY (rule_id, version),
    CONSTRAINT routing_rule_version_reason_chk CHECK (length(btrim(reason)) > 0)
);
DROP TRIGGER IF EXISTS routing_rule_version_append_only ON {app_schema}.routing_rule_version;
CREATE TRIGGER routing_rule_version_append_only BEFORE UPDATE OR DELETE ON {app_schema}.routing_rule_version
    FOR EACH ROW EXECUTE FUNCTION {app_schema}.eit_append_only();

CREATE TABLE IF NOT EXISTS {app_schema}.transfer_wave (
    wave_id            TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    start_date         DATE NOT NULL,
    end_date           DATE NOT NULL,
    status             TEXT NOT NULL DEFAULT 'PLANNED',
    goal               TEXT NOT NULL DEFAULT '',
    capacity_value_usd NUMERIC(14, 2) NOT NULL DEFAULT 0,
    capacity_requests  INT NOT NULL DEFAULT 0,
    created_by         TEXT NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT transfer_wave_status_chk CHECK (status IN ('PLANNED', 'ACTIVE', 'CLOSED')),
    CONSTRAINT transfer_wave_dates_chk CHECK (end_date >= start_date),
    CONSTRAINT transfer_wave_capacity_chk CHECK (capacity_value_usd >= 0 AND capacity_requests >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS transfer_wave_one_active ON {app_schema}.transfer_wave ((true)) WHERE status = 'ACTIVE';

CREATE SEQUENCE IF NOT EXISTS {app_schema}.transfer_request_seq START 10001 MINVALUE 10001 MAXVALUE 99999;
CREATE SEQUENCE IF NOT EXISTS {app_schema}.sap_sto_seq START 10001 MINVALUE 10001 MAXVALUE 99999999;

CREATE TABLE IF NOT EXISTS {app_schema}.transfer_request (
    request_id            TEXT PRIMARY KEY,
    title                 TEXT NOT NULL,
    opportunity_id        TEXT,
    sku                   TEXT NOT NULL,
    product_name          TEXT NOT NULL,
    franchise             TEXT NOT NULL,
    product_family        TEXT NOT NULL DEFAULT '',
    source_location       TEXT NOT NULL,
    source_region         TEXT NOT NULL,
    dest_location         TEXT NOT NULL,
    dest_region           TEXT NOT NULL,
    quantity              INT NOT NULL,
    unit_cost_usd         NUMERIC(14, 2) NOT NULL,
    value_usd             NUMERIC(14, 2) NOT NULL,
    freight_est_usd       NUMERIC(14, 2) NOT NULL DEFAULT 0,
    duty_est_usd          NUMERIC(14, 2) NOT NULL DEFAULT 0,
    write_off_avoided_usd NUMERIC(14, 2) NOT NULL DEFAULT 0,
    net_benefit_usd       NUMERIC(14, 2) NOT NULL DEFAULT 0,
    months_to_expiry      NUMERIC(8, 2),
    registered_in_dest    BOOLEAN NOT NULL DEFAULT true,
    export_control        TEXT NOT NULL DEFAULT 'EAR99',
    priority              TEXT NOT NULL DEFAULT 'MEDIUM',
    need_by_date          DATE,
    justification         TEXT NOT NULL DEFAULT '',
    status                TEXT NOT NULL DEFAULT 'DRAFT',
    current_stage         TEXT,
    wave_id               TEXT CONSTRAINT transfer_request_wave_fk REFERENCES {app_schema}.transfer_wave (wave_id)
                              ON DELETE SET NULL,
    requester_email       TEXT NOT NULL CONSTRAINT transfer_request_requester_fk REFERENCES {app_schema}.person (email),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    submitted_at          TIMESTAMPTZ,
    approved_at           TIMESTAMPTZ,
    completed_at          TIMESTAMPTZ,
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    version               INT NOT NULL DEFAULT 1,
    tags                  TEXT[] NOT NULL DEFAULT '{}',
    CONSTRAINT transfer_request_id_chk CHECK (request_id ~ '^XFER-[0-9]{5}$'),
    CONSTRAINT transfer_request_quantity_chk CHECK (quantity > 0),
    CONSTRAINT transfer_request_value_chk CHECK (unit_cost_usd >= 0 AND value_usd >= 0),
    CONSTRAINT transfer_request_lane_chk CHECK (source_location <> dest_location),
    CONSTRAINT transfer_request_priority_chk CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
    CONSTRAINT transfer_request_status_chk CHECK (status IN ('DRAFT', 'IN_REVIEW', 'READY_FOR_SAP', 'SAP_POSTED',
                                                             'IN_TRANSIT', 'RECEIVED', 'REJECTED', 'CANCELLED')),
    CONSTRAINT transfer_request_stage_chk CHECK (current_stage IS NULL OR current_stage IN ('FINANCE', 'TRADE', 'IBP')),
    CONSTRAINT transfer_request_stage_state_chk CHECK (
        (status <> 'IN_REVIEW' OR current_stage IS NOT NULL)
        AND (status NOT IN ('DRAFT', 'READY_FOR_SAP', 'SAP_POSTED', 'IN_TRANSIT', 'RECEIVED') OR current_stage IS NULL)),
    CONSTRAINT transfer_request_version_chk CHECK (version >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS transfer_request_open_opportunity ON {app_schema}.transfer_request (opportunity_id)
    WHERE opportunity_id IS NOT NULL AND status NOT IN ('REJECTED', 'CANCELLED');
CREATE INDEX IF NOT EXISTS transfer_request_status_idx ON {app_schema}.transfer_request (status, current_stage);
CREATE INDEX IF NOT EXISTS transfer_request_wave_idx ON {app_schema}.transfer_request (wave_id);
CREATE INDEX IF NOT EXISTS transfer_request_requester_idx ON {app_schema}.transfer_request (requester_email);

CREATE TABLE IF NOT EXISTS {app_schema}.approval_step (
    step_id                 BIGSERIAL PRIMARY KEY,
    request_id              TEXT NOT NULL CONSTRAINT approval_step_request_fk
                                REFERENCES {app_schema}.transfer_request (request_id) ON DELETE CASCADE,
    stage                   TEXT NOT NULL,
    seq                     INT NOT NULL,
    assignee_email          TEXT NOT NULL CONSTRAINT approval_step_assignee_fk REFERENCES {app_schema}.person (email),
    original_assignee_email TEXT,
    assigned_via            TEXT NOT NULL DEFAULT 'rule',
    rule_id                 TEXT,
    rule_version            INT,
    routing_warnings        TEXT[] NOT NULL DEFAULT '{}',
    status                  TEXT NOT NULL DEFAULT 'WAITING',
    sla_hours               INT NOT NULL,
    activated_at            TIMESTAMPTZ,
    sla_due_at              TIMESTAMPTZ,
    sla_paused_at           TIMESTAMPTZ,
    decided_at              TIMESTAMPTZ,
    decided_by              TEXT,
    decision_note           TEXT,
    override                BOOLEAN NOT NULL DEFAULT false,
    nudged_at               TIMESTAMPTZ,
    CONSTRAINT approval_step_request_stage_key UNIQUE (request_id, stage),
    CONSTRAINT approval_step_stage_chk CHECK (stage IN ('FINANCE', 'TRADE', 'IBP')),
    CONSTRAINT approval_step_seq_chk CHECK (seq BETWEEN 1 AND 3),
    CONSTRAINT approval_step_via_chk CHECK (assigned_via IN ('rule', 'delegate_ooo', 'backup_inactive', 'fallback_queue',
                                                            'reroute', 'override')),
    CONSTRAINT approval_step_status_chk CHECK (status IN ('WAITING', 'PENDING', 'INFO_REQUESTED', 'APPROVED',
                                                         'REJECTED', 'SKIPPED')),
    CONSTRAINT approval_step_sla_chk CHECK (sla_hours BETWEEN 1 AND 720),
    CONSTRAINT approval_step_active_chk CHECK (status NOT IN ('PENDING', 'INFO_REQUESTED')
                                               OR (activated_at IS NOT NULL AND sla_due_at IS NOT NULL)),
    CONSTRAINT approval_step_paused_chk CHECK ((status = 'INFO_REQUESTED') = (sla_paused_at IS NOT NULL)),
    CONSTRAINT approval_step_decided_chk CHECK (status NOT IN ('APPROVED', 'REJECTED')
                                                OR (decided_at IS NOT NULL AND decided_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS approval_step_one_active ON {app_schema}.approval_step (request_id)
    WHERE status IN ('PENDING', 'INFO_REQUESTED');
CREATE INDEX IF NOT EXISTS approval_step_assignee_idx ON {app_schema}.approval_step (assignee_email, status);

CREATE TABLE IF NOT EXISTS {app_schema}.reroute_event (
    reroute_id   BIGSERIAL PRIMARY KEY,
    request_id   TEXT NOT NULL CONSTRAINT reroute_event_request_fk
                     REFERENCES {app_schema}.transfer_request (request_id) ON DELETE CASCADE,
    step_id      BIGINT CONSTRAINT reroute_event_step_fk REFERENCES {app_schema}.approval_step (step_id) ON DELETE CASCADE,
    stage        TEXT NOT NULL,
    from_email   TEXT,
    to_email     TEXT NOT NULL,
    reason_code  TEXT NOT NULL,
    reason_text  TEXT NOT NULL DEFAULT '',
    rule_id      TEXT,
    rule_version INT,
    actor        TEXT NOT NULL,
    real_user    TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    auto         BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT reroute_event_stage_chk CHECK (stage IN ('FINANCE', 'TRADE', 'IBP')),
    CONSTRAINT reroute_event_reason_chk CHECK (reason_code IN ('WRONG_FRANCHISE_OWNER', 'WRONG_REGION', 'VALUE_THRESHOLD',
                                                               'OUT_OF_OFFICE', 'APPROVER_CHANGED_ROLE', 'OTHER'))
);
CREATE INDEX IF NOT EXISTS reroute_event_request_idx ON {app_schema}.reroute_event (request_id, created_at);
CREATE INDEX IF NOT EXISTS reroute_event_rule_idx ON {app_schema}.reroute_event (rule_id, to_email) WHERE NOT auto;

CREATE TABLE IF NOT EXISTS {app_schema}.comment (
    comment_id   BIGSERIAL PRIMARY KEY,
    request_id   TEXT NOT NULL CONSTRAINT comment_request_fk
                     REFERENCES {app_schema}.transfer_request (request_id) ON DELETE CASCADE,
    parent_id    BIGINT CONSTRAINT comment_parent_fk REFERENCES {app_schema}.comment (comment_id) ON DELETE CASCADE,
    thread_id    BIGINT,
    author_email TEXT NOT NULL,
    real_user    TEXT,
    body         TEXT NOT NULL,
    kind         TEXT NOT NULL DEFAULT 'COMMENT',
    stage        TEXT,
    mentions     TEXT[] NOT NULL DEFAULT '{}',
    resolved     BOOLEAN NOT NULL DEFAULT false,
    resolved_by  TEXT,
    resolved_at  TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    edited_at    TIMESTAMPTZ,
    CONSTRAINT comment_body_chk CHECK (char_length(body) BETWEEN 1 AND 4000),
    CONSTRAINT comment_kind_chk CHECK (kind IN ('COMMENT', 'QUESTION', 'ANSWER', 'DECISION', 'SYSTEM')),
    CONSTRAINT comment_stage_chk CHECK (stage IS NULL OR stage IN ('FINANCE', 'TRADE', 'IBP')),
    CONSTRAINT comment_resolved_chk CHECK (resolved = (resolved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS comment_request_idx ON {app_schema}.comment (request_id, created_at);
CREATE INDEX IF NOT EXISTS comment_thread_idx ON {app_schema}.comment (thread_id);

CREATE TABLE IF NOT EXISTS {app_schema}.notification (
    notification_id BIGSERIAL PRIMARY KEY,
    recipient_email TEXT NOT NULL,
    request_id      TEXT CONSTRAINT notification_request_fk
                        REFERENCES {app_schema}.transfer_request (request_id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    title           TEXT NOT NULL,
    body            TEXT NOT NULL DEFAULT '',
    actor_email     TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    read_at         TIMESTAMPTZ,
    CONSTRAINT notification_kind_chk CHECK (kind IN ('ASSIGNED', 'MENTION', 'INFO_REQUESTED', 'INFO_PROVIDED', 'APPROVED',
                                                     'REJECTED', 'REROUTED', 'SLA_BREACH', 'NUDGE', 'SAP_POSTED',
                                                     'RECEIVED', 'COMMENT'))
);
CREATE INDEX IF NOT EXISTS notification_recipient_idx ON {app_schema}.notification (recipient_email, created_at DESC);
CREATE INDEX IF NOT EXISTS notification_unread_idx ON {app_schema}.notification (recipient_email) WHERE read_at IS NULL;

CREATE TABLE IF NOT EXISTS {app_schema}.activity_event (
    event_id    BIGSERIAL PRIMARY KEY,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    request_id  TEXT CONSTRAINT activity_event_request_fk
                    REFERENCES {app_schema}.transfer_request (request_id) ON DELETE CASCADE,
    actor_email TEXT NOT NULL,
    real_user   TEXT,
    kind        TEXT NOT NULL,
    summary     TEXT NOT NULL,
    payload     JSONB
);
CREATE INDEX IF NOT EXISTS activity_event_request_idx ON {app_schema}.activity_event (request_id, event_id);
CREATE INDEX IF NOT EXISTS activity_event_occurred_idx ON {app_schema}.activity_event (occurred_at DESC);

CREATE TABLE IF NOT EXISTS {app_schema}.sap_movement_order (
    sto_number        TEXT PRIMARY KEY,
    request_id        TEXT NOT NULL CONSTRAINT sap_movement_order_request_key UNIQUE
                          CONSTRAINT sap_movement_order_request_fk
                          REFERENCES {app_schema}.transfer_request (request_id) ON DELETE CASCADE,
    doc_type          TEXT NOT NULL DEFAULT 'UB',
    supplying_plant   TEXT NOT NULL,
    receiving_plant   TEXT NOT NULL,
    sku               TEXT NOT NULL,
    quantity          INT NOT NULL,
    status            TEXT NOT NULL DEFAULT 'CREATED',
    created_by        TEXT NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    goods_issued_at   TIMESTAMPTZ,
    goods_received_at TIMESTAMPTZ,
    simulated         BOOLEAN NOT NULL DEFAULT true,
    payload           JSONB,
    CONSTRAINT sap_movement_order_sto_chk CHECK (sto_number ~ '^45[0-9]{8}$'),
    CONSTRAINT sap_movement_order_status_chk CHECK (status IN ('CREATED', 'GOODS_ISSUED', 'GOODS_RECEIVED')),
    CONSTRAINT sap_movement_order_quantity_chk CHECK (quantity > 0)
);

CREATE TABLE IF NOT EXISTS {app_schema}.action_receipt (
    idempotency_key TEXT PRIMARY KEY,
    request_id      TEXT,
    action          TEXT NOT NULL,
    actor           TEXT NOT NULL,
    response        JSONB NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT action_receipt_key_chk CHECK (char_length(idempotency_key) BETWEEN 1 AND 200)
);

ALTER TABLE {app_schema}.audit_trail ADD COLUMN IF NOT EXISTS real_user TEXT;
"""

migrations.register("domain_0001_workflow", DDL_TABLES)

REQUIRED_OBJECTS = [
    "approval_step_one_active", "transfer_request_open_opportunity", "transfer_wave_one_active",
    "routing_rule_version_append_only", "approval_step_request_stage_key", "transfer_request_status_chk",
    "approval_step_paused_chk", "person_function_chk", "comment_body_chk", "sap_movement_order_sto_chk",
]

# Tables that belong to the demo data (Admin › Reset demo deletes these, children first). Never app_role,
# audit_trail, e_signature or the append-only routing_rule_version.
RESET_ORDER = ("action_receipt", "notification", "activity_event", "comment", "reroute_event", "sap_movement_order",
               "approval_step", "transfer_request", "transfer_wave", "routing_rule", "person")

# ------------------------------------------------------------------------------------------------ column docs
# (name, postgres type, comment, fk "table.column" | None) — the first entries matching PK are the primary key.
C = tuple[str, str, str, str | None]

APP_TABLES: dict[str, dict] = {
    "person": {"domain": "routing", "pk": ["email"],
               "comment": "Directory of everyone who requests, approves or coordinates transfers (synthetic people "
                          "plus real users an admin adds); out-of-office window and delegate drive routing.",
               "columns": [
                   ("email", "text", "Lower-case email (synthetic people use @halcyon-medtech.example)", None),
                   ("display_name", "text", "Name shown in the app", None),
                   ("title", "text", "Job title", None),
                   ("function", "text", "DEMAND, COE, FINANCE, TRADE or IBP", None),
                   ("franchise", "text", "Franchise the person owns, if any", None),
                   ("region", "text", "Region the person covers, if any", None),
                   ("active", "boolean", "False when the person left the role (routing falls back to the rule's backup)", None),
                   ("ooo_from", "date", "Out-of-office start (inclusive)", None),
                   ("ooo_to", "date", "Out-of-office end (inclusive)", None),
                   ("delegate_email", "text", "Who approves while the person is away", "person.email"),
                   ("is_synthetic", "boolean", "True for seeded demo people", None),
                   ("avatar_hue", "integer", "Avatar colour hue 0–359", None),
                   ("created_at", "timestamp with time zone", "Created", None),
                   ("updated_at", "timestamp with time zone", "Last change", None)]},
    "routing_rule": {"domain": "routing", "pk": ["rule_id"],
                     "comment": "Business-authored, deterministic approval routing: stage × franchise × source/dest "
                                "region × value band → approver (+ backup). Versioned; every change needs a reason.",
                     "columns": [
                         ("rule_id", "text", "RR-<FIN|TRD|IBP>-nnn", None),
                         ("stage", "text", "FINANCE, TRADE or IBP", None),
                         ("franchise", "text", "Franchise or * (any)", None),
                         ("source_region", "text", "Shipping region or *", None),
                         ("dest_region", "text", "Receiving region or *", None),
                         ("min_value_usd", "numeric", "Lower bound of the value band (inclusive)", None),
                         ("max_value_usd", "numeric", "Upper bound of the value band (exclusive), null = none", None),
                         ("approver_email", "text", "Approver", "person.email"),
                         ("backup_email", "text", "Backup when the approver is inactive", "person.email"),
                         ("sla_hours", "integer", "SLA in calendar hours (null = stage default)", None),
                         ("priority", "integer", "Lower wins (before specificity)", None),
                         ("active", "boolean", "Inactive rules never match", None),
                         ("notes", "text", "Why the rule exists", None),
                         ("version", "integer", "Bumped on every change (optimistic concurrency)", None),
                         ("updated_by", "text", "Who changed it last", None),
                         ("updated_at", "timestamp with time zone", "Last change", None)]},
    "routing_rule_version": {"domain": "routing", "pk": ["rule_id", "version"],
                             "comment": "Append-only history of every routing rule version (trigger refuses UPDATE/DELETE).",
                             "columns": [
                                 ("rule_id", "text", "Rule", "routing_rule.rule_id"),
                                 ("version", "integer", "Version number", None),
                                 ("snapshot", "jsonb", "The rule as it was saved", None),
                                 ("changed_by", "text", "Acting identity", None),
                                 ("real_user", "text", "Signed-in user", None),
                                 ("changed_at", "timestamp with time zone", "When", None),
                                 ("reason", "text", "Why (required)", None)]},
    "transfer_wave": {"domain": "waves", "pk": ["wave_id"],
                      "comment": "Two-week transfer waves (sprints) with value and request capacity; one ACTIVE at a time.",
                      "columns": [
                          ("wave_id", "text", "WAVE-<iso year>-<iso week>", None),
                          ("name", "text", "Display name", None),
                          ("start_date", "date", "First day", None),
                          ("end_date", "date", "Last day", None),
                          ("status", "text", "PLANNED, ACTIVE or CLOSED", None),
                          ("goal", "text", "What the wave should achieve", None),
                          ("capacity_value_usd", "numeric", "Value the wave can move", None),
                          ("capacity_requests", "integer", "Requests the wave can take", None),
                          ("created_by", "text", "Creator", None),
                          ("created_at", "timestamp with time zone", "Created", None),
                          ("updated_at", "timestamp with time zone", "Last change", None)]},
    "transfer_request": {"domain": "workflow", "pk": ["request_id"],
                         "comment": "A cross-region excess-inventory transfer moving through Finance → Trade → IBP → SAP "
                                    "(simulated); values copied from the gold opportunity at creation.",
                         "columns": [
                             ("request_id", "text", "XFER-<5 digits>", None),
                             ("title", "text", "Short title", None),
                             ("opportunity_id", "text", "Gold opportunity the request was raised from",
                              "gold_transfer_opportunity.opportunity_id"),
                             ("sku", "text", "Material number", "gold_excess_position.sku"),
                             ("product_name", "text", "Material description", None),
                             ("franchise", "text", "Franchise", None),
                             ("product_family", "text", "Product family", None),
                             ("source_location", "text", "Shipping location", None),
                             ("source_region", "text", "Shipping region", None),
                             ("dest_location", "text", "Receiving location", None),
                             ("dest_region", "text", "Receiving region", None),
                             ("quantity", "integer", "Units to move", None),
                             ("unit_cost_usd", "numeric", "Standard cost per unit", None),
                             ("value_usd", "numeric", "quantity × unit cost", None),
                             ("freight_est_usd", "numeric", "Estimated freight", None),
                             ("duty_est_usd", "numeric", "Estimated duty and fees", None),
                             ("write_off_avoided_usd", "numeric", "Write-off avoided", None),
                             ("net_benefit_usd", "numeric", "Write-off avoided − freight − duty", None),
                             ("months_to_expiry", "numeric", "Months to the earliest batch expiry at the source", None),
                             ("registered_in_dest", "boolean", "SKU registered in the destination country", None),
                             ("export_control", "text", "Export classification", None),
                             ("priority", "text", "LOW, MEDIUM, HIGH or CRITICAL", None),
                             ("need_by_date", "date", "Date the destination needs the stock", None),
                             ("justification", "text", "Why the move is needed", None),
                             ("status", "text", "DRAFT … RECEIVED / REJECTED / CANCELLED", None),
                             ("current_stage", "text", "Active approval stage while IN_REVIEW", None),
                             ("wave_id", "text", "Transfer wave", "transfer_wave.wave_id"),
                             ("requester_email", "text", "Requester", "person.email"),
                             ("created_at", "timestamp with time zone", "Created", None),
                             ("submitted_at", "timestamp with time zone", "Submitted for approval", None),
                             ("approved_at", "timestamp with time zone", "All three approvals done", None),
                             ("completed_at", "timestamp with time zone", "Received, rejected or cancelled", None),
                             ("updated_at", "timestamp with time zone", "Last change", None),
                             ("version", "integer", "Bumped on every action (expected_version)", None),
                             ("tags", "ARRAY", "Labels (expiry-risk, export-controlled, …)", None)]},
    "approval_step": {"domain": "workflow", "pk": ["step_id"],
                      "comment": "One approval per stage of a request, routed by the engine; at most one active step.",
                      "columns": [
                          ("step_id", "bigint", "Step id", None),
                          ("request_id", "text", "Request", "transfer_request.request_id"),
                          ("stage", "text", "FINANCE, TRADE or IBP", None),
                          ("seq", "integer", "1, 2 or 3", None),
                          ("assignee_email", "text", "Current approver", "person.email"),
                          ("original_assignee_email", "text", "Rule approver before a correction / reroute", None),
                          ("assigned_via", "text", "rule, delegate_ooo, backup_inactive, fallback_queue, reroute, override", None),
                          ("rule_id", "text", "Winning rule", "routing_rule.rule_id"),
                          ("rule_version", "integer", "Rule version at routing time", None),
                          ("routing_warnings", "ARRAY", "ROUTING_GAP, AMBIGUOUS_RULES, INACTIVE_APPROVER, OUT_OF_OFFICE", None),
                          ("status", "text", "WAITING, PENDING, INFO_REQUESTED, APPROVED, REJECTED, SKIPPED", None),
                          ("sla_hours", "integer", "SLA in calendar hours", None),
                          ("activated_at", "timestamp with time zone", "When the step became PENDING", None),
                          ("sla_due_at", "timestamp with time zone", "activated_at + SLA (+ paused time)", None),
                          ("sla_paused_at", "timestamp with time zone", "Info requested at (SLA clock paused)", None),
                          ("decided_at", "timestamp with time zone", "Decision time", None),
                          ("decided_by", "text", "Who decided", None),
                          ("decision_note", "text", "Decision note / reason", None),
                          ("override", "boolean", "Decided by a coordinator / admin on the assignee's behalf", None),
                          ("nudged_at", "timestamp with time zone", "Last nudge (max one per hour)", None)]},
    "reroute_event": {"domain": "routing", "pk": ["reroute_id"],
                      "comment": "Every reassignment: auto=true when the engine corrected routing (out of office, inactive "
                                 "approver, gap), false for a manual reroute with a reason code.",
                      "columns": [
                          ("reroute_id", "bigint", "Reroute id", None),
                          ("request_id", "text", "Request", "transfer_request.request_id"),
                          ("step_id", "bigint", "Step", "approval_step.step_id"),
                          ("stage", "text", "Stage", None),
                          ("from_email", "text", "Previous / rule approver", None),
                          ("to_email", "text", "New approver", None),
                          ("reason_code", "text", "WRONG_FRANCHISE_OWNER, WRONG_REGION, VALUE_THRESHOLD, OUT_OF_OFFICE, "
                                                  "APPROVER_CHANGED_ROLE, OTHER", None),
                          ("reason_text", "text", "Free-text reason", None),
                          ("rule_id", "text", "Rule that routed the step", "routing_rule.rule_id"),
                          ("rule_version", "integer", "Rule version", None),
                          ("actor", "text", "Acting identity (the engine for auto corrections)", None),
                          ("real_user", "text", "Signed-in user", None),
                          ("created_at", "timestamp with time zone", "When", None),
                          ("auto", "boolean", "Engine correction at routing time", None)]},
    "comment": {"domain": "collaboration", "pk": ["comment_id"],
                "comment": "Threaded, stage-tagged comments, questions and answers with @mentions on a request.",
                "columns": [
                    ("comment_id", "bigint", "Comment id", None),
                    ("request_id", "text", "Request", "transfer_request.request_id"),
                    ("parent_id", "bigint", "Replied-to comment", "comment.comment_id"),
                    ("thread_id", "bigint", "Root comment of the thread", None),
                    ("author_email", "text", "Acting identity", None),
                    ("real_user", "text", "Signed-in user", None),
                    ("body", "text", "Text (1–4000 characters)", None),
                    ("kind", "text", "COMMENT, QUESTION, ANSWER, DECISION, SYSTEM", None),
                    ("stage", "text", "Stage the comment refers to", None),
                    ("mentions", "ARRAY", "Mentioned emails", None),
                    ("resolved", "boolean", "Thread resolved", None),
                    ("resolved_by", "text", "Who resolved it", None),
                    ("resolved_at", "timestamp with time zone", "When", None),
                    ("created_at", "timestamp with time zone", "Posted", None),
                    ("edited_at", "timestamp with time zone", "Last edit", None)]},
    "notification": {"domain": "collaboration", "pk": ["notification_id"],
                     "comment": "In-app notifications (assignments, mentions, info requests, decisions, SLA breaches, SAP).",
                     "columns": [
                         ("notification_id", "bigint", "Notification id", None),
                         ("recipient_email", "text", "Recipient", None),
                         ("request_id", "text", "Request", "transfer_request.request_id"),
                         ("kind", "text", "ASSIGNED, MENTION, INFO_REQUESTED, … , COMMENT", None),
                         ("title", "text", "Title", None),
                         ("body", "text", "Body", None),
                         ("actor_email", "text", "Who triggered it", None),
                         ("created_at", "timestamp with time zone", "When", None),
                         ("read_at", "timestamp with time zone", "Read at", None)]},
    "activity_event": {"domain": "collaboration", "pk": ["event_id"],
                       "comment": "The live feed: one row per action (polled by the UI every 4 s through /api/events).",
                       "columns": [
                           ("event_id", "bigint", "Monotonic event id (the feed cursor)", None),
                           ("occurred_at", "timestamp with time zone", "When", None),
                           ("request_id", "text", "Request", "transfer_request.request_id"),
                           ("actor_email", "text", "Acting identity", None),
                           ("real_user", "text", "Signed-in user", None),
                           ("kind", "text", "Action / event kind", None),
                           ("summary", "text", "One-line summary", None),
                           ("payload", "jsonb", "Details", None)]},
    "sap_movement_order": {"domain": "execution", "pk": ["sto_number"],
                           "comment": "SAP S/4HANA (simulated) stock transport order with goods issue / receipt events.",
                           "columns": [
                               ("sto_number", "text", "STO number (45 + 8 digits)", None),
                               ("request_id", "text", "Request", "transfer_request.request_id"),
                               ("doc_type", "text", "Document type (UB = intra-company STO)", None),
                               ("supplying_plant", "text", "Shipping location", None),
                               ("receiving_plant", "text", "Receiving location", None),
                               ("sku", "text", "Material", None),
                               ("quantity", "integer", "Units", None),
                               ("status", "text", "CREATED, GOODS_ISSUED, GOODS_RECEIVED", None),
                               ("created_by", "text", "Who sent it to SAP", None),
                               ("created_at", "timestamp with time zone", "Created", None),
                               ("goods_issued_at", "timestamp with time zone", "Goods issue", None),
                               ("goods_received_at", "timestamp with time zone", "Goods receipt", None),
                               ("simulated", "boolean", "Always true — the SAP connector is simulated", None),
                               ("payload", "jsonb", "Simulated SAP document", None)]},
    "action_receipt": {"domain": "workflow", "pk": ["idempotency_key"],
                       "comment": "Idempotency receipts: a replayed Idempotency-Key returns the recorded response.",
                       "columns": [
                           ("idempotency_key", "text", "Client key", None),
                           ("request_id", "text", "Request", "transfer_request.request_id"),
                           ("action", "text", "Action", None),
                           ("actor", "text", "Acting identity", None),
                           ("response", "jsonb", "Recorded response", None),
                           ("created_at", "timestamp with time zone", "When", None)]},
    "audit_trail": {"domain": "routing", "pk": ["audit_id"],
                    "comment": "Append-only audit of every governed write (who, as whom, what, before/after, why).",
                    "columns": [
                        ("audit_id", "bigint", "Audit id", None),
                        ("occurred_at", "timestamp with time zone", "When", None),
                        ("actor", "text", "Acting identity", None),
                        ("action", "text", "Action", None),
                        ("entity_type", "text", "Entity type", None),
                        ("entity_id", "text", "Entity id", None),
                        ("before_value", "jsonb", "Before", None),
                        ("after_value", "jsonb", "After", None),
                        ("reason", "text", "Reason", None),
                        ("signature_id", "text", "E-signature (unused here)", "e_signature.signature_id"),
                        ("real_user", "text", "Signed-in user", None)]},
    "e_signature": {"domain": "routing", "pk": ["signature_id"],
                    "comment": "Append-only electronic signatures (core governance table; not used by this workflow).",
                    "columns": [
                        ("signature_id", "text", "Signature id", None),
                        ("signer", "text", "Signer", None),
                        ("meaning", "text", "AUTHORED, REVIEWED, APPROVED, REJECTED", None),
                        ("signed_at", "timestamp with time zone", "When", None),
                        ("record_type", "text", "Signed record type", None),
                        ("record_id", "text", "Signed record id", None),
                        ("record_hash", "text", "SHA-256 of the record", None),
                        ("reason", "text", "Reason", None)]},
    "app_role": {"domain": "routing", "pk": ["email", "role"],
                 "comment": "In-app admin / coordinator grants (deployer and bootstrap admins come from the environment).",
                 "columns": [
                     ("email", "text", "Grantee", None),
                     ("role", "text", "admin or coordinator", None),
                     ("granted_by", "text", "Granted by", None),
                     ("granted_at", "timestamp with time zone", "Granted at", None),
                     ("reason", "text", "Reason", None),
                     ("revoked_by", "text", "Revoked by", None),
                     ("revoked_at", "timestamp with time zone", "Revoked at", None),
                     ("revoke_reason", "text", "Revoke reason", None)]},
    "schema_migrations": {"domain": "routing", "pk": ["name"],
                          "comment": "Applied startup migrations (name + checksum).",
                          "columns": [
                              ("name", "text", "Migration", None),
                              ("checksum", "text", "SQL checksum", None),
                              ("applied_at", "timestamp with time zone", "Applied at", None)]},
}
