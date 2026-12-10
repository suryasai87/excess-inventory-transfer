// TypeScript mirror of CONTRACT.md §6 — keep both in step. Every read is wrapped in an Envelope.

export type Source = "lakebase" | "warehouse" | "synthetic";

export interface Envelope<T> {
  source: Source;
  as_of: string | null;
  degraded_reason?: string | null;
  data: T;
}

export type Stage = "FINANCE" | "TRADE" | "IBP";
export type PersonFunction = "DEMAND" | "COE" | "FINANCE" | "TRADE" | "IBP";
export type RequestStatus = "DRAFT" | "IN_REVIEW" | "READY_FOR_SAP" | "SAP_POSTED" | "IN_TRANSIT" | "RECEIVED" | "REJECTED" | "CANCELLED";
export type StepStatus = "WAITING" | "PENDING" | "INFO_REQUESTED" | "APPROVED" | "REJECTED" | "SKIPPED";
export type ColumnId = "DRAFT" | "FINANCE" | "TRADE" | "IBP" | "READY_FOR_SAP" | "EXECUTION" | "DONE" | "CLOSED";
export type Priority = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type SlaState = "ok" | "warning" | "breached" | "paused" | "none";
export type AssignedVia = "rule" | "delegate_ooo" | "backup_inactive" | "fallback_queue" | "reroute" | "override";
export type RoutingWarningCode = "ROUTING_GAP" | "AMBIGUOUS_RULES" | "INACTIVE_APPROVER" | "OUT_OF_OFFICE";
export type RerouteReason = "WRONG_FRANCHISE_OWNER" | "WRONG_REGION" | "VALUE_THRESHOLD" | "OUT_OF_OFFICE" | "APPROVER_CHANGED_ROLE" | "OTHER";
export type CommentKind = "COMMENT" | "QUESTION" | "ANSWER" | "DECISION" | "SYSTEM";
export type WorkflowAction =
  | "submit" | "approve" | "reject" | "request_info" | "provide_info" | "reroute" | "nudge"
  | "send_to_sap" | "goods_issue" | "goods_receipt" | "cancel" | "assign_wave";

// ------------------------------------------------------------------ identity & reference
export interface Person {
  email: string;
  display_name: string;
  title: string;
  function: PersonFunction;
  franchise: string | null;
  region: string | null;
  active: boolean;
  ooo_from: string | null;
  ooo_to: string | null;
  delegate_email: string | null;
  is_synthetic: boolean;
  avatar_hue: number;
  /** computed: out of office today */
  out_of_office?: boolean;
}

export interface Me {
  email: string;            // acting identity (persona when acting as one)
  real_email: string;       // the signed-in Databricks user
  display_name: string | null;
  acting_as: Person | null;
  person: Person | null;    // directory entry of the acting identity, if any
  roles: string[];          // of the REAL user: "admin" | "coordinator"
  is_admin: boolean;
  is_coordinator: boolean;
  /** acting identity may run coordinator workflow actions (COE persona, or real coordinator/admin) */
  can_coordinate: boolean;
  demo_personas: boolean;
  kiosk: boolean;
}

export interface StageInfo { stage: Stage; seq: number; label: string; default_sla_hours: number; checks: string }
export interface LocationRef { location_id: string; location_name: string; country: string; region: string }
export interface Reference {
  company: string;
  email_domain: string;
  stages: StageInfo[];
  franchises: string[];
  regions: string[];
  locations: LocationRef[];
  reroute_reasons: RerouteReason[];
  priorities: Priority[];
}

// ------------------------------------------------------------------ lakehouse (gold)
export interface Opportunity {
  opportunity_id: string;
  sku: string;
  product_name: string;
  franchise: string;
  product_family: string;
  source_location: string;
  source_region: string;
  dest_location: string;
  dest_region: string;
  transferable_units: number;
  unit_cost_usd: number;
  value_usd: number;
  source_days_of_supply: number;
  dest_days_of_supply: number;
  months_to_expiry: number;
  freight_est_usd: number;
  duty_est_usd: number;
  write_off_avoided_usd: number;
  net_benefit_usd: number;
  lead_time_days: number;
  registered_in_dest: boolean;
  export_control: string;
  score: number;
  rationale: string;
  as_of: string;
  request_id?: string | null;
  request_status?: RequestStatus | null;
}

export interface ExcessPosition {
  position_id: string;
  location_id: string;
  location_name: string;
  region: string;
  sku: string;
  product_name: string;
  franchise: string;
  product_family: string;
  on_hand_units: number;
  monthly_demand_units: number;
  days_of_supply: number;
  target_dos_days: number;
  excess_units: number;
  excess_value_usd: number;
  months_to_expiry: number;
  risk_bucket: "EXPIRY_RISK" | "SLOW_MOVING" | "OVERSTOCK";
  as_of: string;
}

export interface Lane {
  lane: string;
  source_region: string;
  dest_region: string;
  opportunities: number;
  value_usd: number;
  net_benefit_usd: number;
  lead_time_days: number;
}

export interface CycleMonth {
  month: string;
  requests: number;
  avg_cycle_days: number;
  p90_cycle_days: number;
  avg_finance_days: number;
  avg_trade_days: number;
  avg_ibp_days: number;
  misroute_rate: number;
  misroute_delay_days: number;
  expired_value_usd: number;
}

export interface MisrouteCause { stage: Stage; cause: string; misroutes: number; share: number; avg_delay_days: number }

export interface Baseline {
  monthly: CycleMonth[];
  causes: MisrouteCause[];
  summary: { requests: number; avg_cycle_days: number; p90_cycle_days: number; misroute_rate: number; misroute_delay_days: number; expired_value_usd: number };
}

// ------------------------------------------------------------------ workflow
export interface RoutingWarning { code: RoutingWarningCode; message: string }

export interface RouteDecision {
  stage: Stage;
  seq: number;
  assignee_email: string;
  assignee_name: string;
  assigned_via: AssignedVia;
  rule_id: string | null;
  rule_version: number | null;
  sla_hours: number;
  warnings: RoutingWarning[];
  explanation: string;
  candidates: { rule_id: string; approver_email: string; priority: number; specificity: number }[];
}

export interface PersonRef { email: string; display_name: string; title?: string; avatar_hue?: number }

export interface ApprovalStep {
  step_id: number;
  stage: Stage;
  seq: number;
  assignee: PersonRef;
  original_assignee_email: string | null;
  assigned_via: AssignedVia;
  rule_id: string | null;
  rule_version: number | null;
  routing_warnings: string[];
  status: StepStatus;
  sla_hours: number;
  activated_at: string | null;
  sla_due_at: string | null;
  sla_state: SlaState;
  /** 0..1+ share of the SLA used (null when not active) */
  sla_used: number | null;
  decided_at: string | null;
  decided_by: string | null;
  decision_note: string | null;
  override: boolean;
}

export interface RequestSummary {
  request_id: string;
  title: string;
  opportunity_id: string | null;
  sku: string;
  product_name: string;
  franchise: string;
  source_location: string;
  source_region: string;
  dest_location: string;
  dest_region: string;
  quantity: number;
  value_usd: number;
  net_benefit_usd: number;
  priority: Priority;
  status: RequestStatus;
  column: ColumnId;
  current_stage: Stage | null;
  current_assignee: PersonRef | null;
  sla_state: SlaState;
  sla_due_at: string | null;
  wave_id: string | null;
  requester: PersonRef;
  created_at: string;
  submitted_at: string | null;
  updated_at: string;
  version: number;
  comment_count: number;
  open_questions: number;
  routing_warnings: string[];
  tags: string[];
}

export type BoardCard = RequestSummary & {
  /** stages done so far, for the mini progress bar */
  stages_done: number;
  days_in_column: number;
};

export interface BoardColumn { id: ColumnId; label: string; stage: Stage | null; cards: BoardCard[]; count: number; value_usd: number }
export interface Board { columns: BoardColumn[]; totals: { count: number; value_usd: number } }

export interface Comment {
  comment_id: number;
  request_id: string;
  parent_id: number | null;
  thread_id: number;
  author: PersonRef;
  real_user: string | null;
  body: string;
  kind: CommentKind;
  stage: Stage | null;
  mentions: string[];
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  edited_at: string | null;
}

/** A thread = root comment + replies (oldest first). */
export interface Thread { root: Comment; replies: Comment[] }

export interface ActivityEvent {
  event_id: number;
  occurred_at: string;
  request_id: string | null;
  actor: PersonRef;
  real_user: string | null;
  kind: string;
  summary: string;
  payload: Record<string, unknown> | null;
}

export interface SapOrder {
  sto_number: string;
  doc_type: string;
  supplying_plant: string;
  receiving_plant: string;
  sku: string;
  quantity: number;
  status: "CREATED" | "GOODS_ISSUED" | "GOODS_RECEIVED";
  created_by: string;
  created_at: string;
  goods_issued_at: string | null;
  goods_received_at: string | null;
  simulated: boolean;
}

export interface RerouteEvent {
  reroute_id: number;
  request_id: string;
  stage: Stage;
  from: PersonRef;
  to: PersonRef;
  reason_code: RerouteReason;
  reason_text: string;
  rule_id: string | null;
  actor: string;
  created_at: string;
  auto: boolean;
}

export interface RequestDetail extends RequestSummary {
  product_family: string;
  unit_cost_usd: number;
  freight_est_usd: number;
  duty_est_usd: number;
  write_off_avoided_usd: number;
  months_to_expiry: number | null;
  registered_in_dest: boolean;
  export_control: string;
  need_by_date: string | null;
  justification: string;
  approved_at: string | null;
  completed_at: string | null;
  steps: ApprovalStep[];
  threads: Thread[];
  activity: ActivityEvent[];
  reroutes: RerouteEvent[];
  sap_order: SapOrder | null;
  /** what the acting identity may do now (server-computed; buttons render from this) */
  allowed_actions: WorkflowAction[];
  opportunity: Opportunity | null;
}

export interface Notification {
  notification_id: number;
  recipient_email: string;
  request_id: string | null;
  kind: string;
  title: string;
  body: string;
  actor: PersonRef | null;
  created_at: string;
  read_at: string | null;
}

export interface InboxItem { request: RequestSummary; step: ApprovalStep | null; reason: string }
export interface Inbox {
  approvals: InboxItem[];
  info_requests: InboxItem[];
  mentions: Notification[];
  counts: { approvals: number; info_requests: number; mentions: number; breached: number };
}

export interface Viewer { email: string; display_name: string; since: string }
export interface Brief { markdown: string; source: "llm" | "rules"; model: string | null; generated_at: string }

export interface Overview {
  kpis: {
    open_requests: number;
    in_review_value_usd: number;
    ready_for_sap: number;
    in_execution: number;
    completed_30d: number;
    avg_cycle_days_app: number | null;
    legacy_avg_cycle_days: number;
    sla_breaches: number;
    info_requests_open: number;
    auto_corrections: number;
    manual_reroutes: number;
    net_benefit_in_flight_usd: number;
  };
  funnel: { column: ColumnId; label: string; count: number; value_usd: number }[];
  stage_aging: { stage: Stage; open: number; avg_hours_in_stage: number; breached: number }[];
  cycle_trend: { month: string; legacy_avg_days: number | null; app_avg_days: number | null }[];
  lanes: Lane[];
  recent_activity: ActivityEvent[];
  top_opportunities: Opportunity[];
}

// ------------------------------------------------------------------ waves
export interface WaveSummary {
  wave_id: string;
  name: string;
  start_date: string;
  end_date: string;
  status: "PLANNED" | "ACTIVE" | "CLOSED";
  goal: string;
  capacity_value_usd: number;
  capacity_requests: number;
  committed_requests: number;
  committed_value_usd: number;
  completed_requests: number;
  completed_value_usd: number;
  by_column: Partial<Record<ColumnId, number>>;
  days_left: number | null;
}

export interface WaveDetail {
  wave: WaveSummary;
  requests: RequestSummary[];
  backlog: RequestSummary[];
  burndown: { date: string; remaining_requests: number; remaining_value_usd: number; ideal_requests: number }[];
  velocity: { wave_id: string; name: string; completed_requests: number; completed_value_usd: number }[];
}

// ------------------------------------------------------------------ routing admin
export interface RoutingRule {
  rule_id: string;
  stage: Stage;
  franchise: string;
  source_region: string;
  dest_region: string;
  min_value_usd: number;
  max_value_usd: number | null;
  approver_email: string;
  approver: PersonRef | null;
  backup_email: string | null;
  sla_hours: number;
  priority: number;
  active: boolean;
  notes: string;
  version: number;
  updated_by: string | null;
  updated_at: string | null;
  /** computed: warnings that affect this rule (inactive approver, OOO, ambiguity) */
  flags: RoutingWarningCode[];
}

export interface CoverageCell {
  franchise: string;
  region: string;
  assignee_email: string;
  assignee_name: string;
  rule_id: string | null;
  warnings: RoutingWarningCode[];
}

export interface RuleVersion { rule_id: string; version: number; snapshot: Partial<RoutingRule>; changed_by: string; real_user: string | null; changed_at: string; reason: string }

export interface Insight {
  insight_id: string;
  kind: "INACTIVE_APPROVER" | "OUT_OF_OFFICE" | "ROUTING_GAP" | "AMBIGUOUS_RULES" | "REPEATED_REROUTE";
  severity: "high" | "medium" | "low";
  stage: Stage;
  rule_ids: string[];
  title: string;
  detail: string;
  suggestion: { action: "update_rule" | "create_rule" | "deactivate_rule"; rule_id?: string; changes?: Partial<RoutingRule>; rule?: Partial<RoutingRule>; summary: string } | null;
  affected_open_requests: string[];
}

export interface RoutingRulesPayload { rules: RoutingRule[]; coverage: Partial<Record<Stage, CoverageCell[]>> }
export interface RoutingInsightsPayload { insights: Insight[]; reroutes: RerouteEvent[]; legacy_causes: MisrouteCause[] }
export interface RoutePreview { decisions: RouteDecision[]; source: "lakebase" | "synthetic" }
export interface ApplyInsightResult { applied: RoutingRule; insight_id: string }

// ------------------------------------------------------------------ data model (CONTRACT §7)
export type DataModelLayer = "bronze" | "silver" | "gold" | "lakebase_serving" | "lakebase_app";
export interface DataModelColumn { name: string; type: string; comment: string; pk: boolean; fk: string | null }
export interface DataModelTable { name: string; schema: string; layer: DataModelLayer; comment: string; primary_key: string[]; columns: DataModelColumn[] }
export interface DataModelPayload {
  schemas: { name: string; layer?: string; comment?: string }[];
  tables: DataModelTable[];
  domains: { name: string; description: string; tables: string[] }[];
  relationships: { from: string; to: string; label: string }[];
  primary_keys: Record<string, string[]>;
  architecture: {
    nodes: { id: string; label: string; kind: "external" | "uc" | "lakebase" | "app" | "ml"; lane?: string; sublabel?: string }[];
    edges: { from: string; to: string; label?: string }[];
  };
}

// ------------------------------------------------------------------ admin & platform
export interface AdminEntry { email: string; source: "deployer" | "bootstrap" | "granted"; granted_by: string | null; granted_at: string | null; reason: string | null; removable: boolean }
export interface AccessList { admins: AdminEntry[]; coordinators: AdminEntry[]; store: { ok: boolean; error: string | null } }
export interface WorkspaceUser { email: string; display_name: string | null }
export interface WorkspaceUserSearch { users: WorkspaceUser[]; source: "scim" | "none"; reason: string | null }
export interface ResetDemoResult { ok: boolean; counts: Record<string, number> }
export interface AuditRow { audit_id: number; occurred_at: string; actor: string; action: string; entity_type: string; entity_id: string; before_value: unknown; after_value: unknown; reason: string }

export interface ResourceItem { label: string; value: string; url: string | null }
export interface ResourceGroup { title: string; items: ResourceItem[] }
export interface PlatformResources { groups: ResourceGroup[] }

export interface Health {
  status: "ok" | "degraded";
  version: string;
  app_name: string;
  lakebase: { ok: boolean; latency_ms: number | null; error: string | null };
  warehouse: { ok: boolean; error: string | null };
  migrations: { status: string; applied: string[]; error: string | null };
  seed: { status: string; counts: Record<string, number> };
  kiosk: boolean;
  demo_personas: boolean;
  ai_enabled: boolean;
}
