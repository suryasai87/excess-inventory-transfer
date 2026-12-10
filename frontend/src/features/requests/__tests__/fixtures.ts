// Test-only fixtures for the workflow screens (never imported by app code). Shapes follow src/lib/types.ts exactly.
import { MotionGlobalConfig } from "framer-motion";
import { env, Fixture } from "../../../test/render";
import type {
  ApprovalStep, Board, BoardCard, Brief, Inbox, Me, Opportunity, Person, Reference, RequestDetail, RequestSummary,
  RouteDecision, Thread, WaveSummary,
} from "../../../lib/types";

MotionGlobalConfig.skipAnimations = true;

const D = "halcyon-medtech.example";
export const email = (h: string) => `${h}@${D}`;

function person(h: string, display_name: string, title: string, fn: Person["function"], extra: Partial<Person> = {}): Person {
  return {
    email: email(h), display_name, title, function: fn, franchise: null, region: null, active: true, ooo_from: null, ooo_to: null,
    delegate_email: null, is_synthetic: true, avatar_hue: 200, out_of_office: false, ...extra,
  };
}

export const PEOPLE: Person[] = [
  person("ethan.brooks", "Ethan Brooks", "Demand Planner", "DEMAND", { region: "NA", avatar_hue: 30 }),
  person("sam.okafor", "Sam Okafor", "Demand CoE Lead (routing queue owner)", "COE", { avatar_hue: 90 }),
  person("lukas.brenner", "Lukas Brenner", "Finance Controller — Orthopaedics EMEA", "FINANCE", { franchise: "Orthopaedics", region: "EMEA", ooo_from: "2026-12-05", ooo_to: "2026-12-18", delegate_email: email("sofia.marchetti"), out_of_office: true }),
  person("sofia.marchetti", "Sofia Marchetti", "Finance Controller — Surgery EMEA", "FINANCE", { franchise: "Surgery", region: "EMEA", avatar_hue: 320 }),
  person("dana.whitfield", "Dana Whitfield", "Finance Controller — Orthopaedics NA", "FINANCE", { franchise: "Orthopaedics", region: "NA" }),
  person("james.oconnor", "James O'Connor", "Trade Compliance — Americas North import", "TRADE", { region: "NA" }),
  person("tom.becker", "Tom Becker", "IBP Lead — Orthopaedics NA", "IBP", { franchise: "Orthopaedics", region: "NA" }),
];
export const P = Object.fromEntries(PEOPLE.map((p) => [p.email.split("@")[0], p])) as Record<string, Person>;
export const ref = (p: Person) => ({ email: p.email, display_name: p.display_name, title: p.title, avatar_hue: p.avatar_hue });

export function meAs(p: Person | null, extra: Partial<Me> = {}): Me {
  return {
    email: p?.email ?? "real.user@example.com", real_email: "real.user@example.com", display_name: p?.display_name ?? "Real User",
    acting_as: p, person: p, roles: [], is_admin: false, is_coordinator: false, can_coordinate: p?.function === "COE", demo_personas: true, kiosk: false, ...extra,
  };
}

export const REFERENCE: Reference = {
  company: "Halcyon MedTech (synthetic)",
  email_domain: D,
  stages: [
    { stage: "FINANCE", seq: 1, label: "Finance", default_sla_hours: 48, checks: "Margin" },
    { stage: "TRADE", seq: 2, label: "Trade compliance", default_sla_hours: 48, checks: "Registration" },
    { stage: "IBP", seq: 3, label: "IBP", default_sla_hours: 24, checks: "Balance" },
  ],
  franchises: ["Cardiovascular", "Orthopaedics", "Surgery", "Vision"],
  regions: ["APAC", "EMEA", "LATAM", "NA"],
  locations: [
    { location_id: "US-MEM", location_name: "Memphis Distribution Center", country: "US", region: "NA" },
    { location_id: "NL-VNL", location_name: "Venlo Distribution Center", country: "NL", region: "EMEA" },
    { location_id: "GB-MKY", location_name: "Milton Keynes Distribution Center", country: "GB", region: "EMEA" },
  ],
  reroute_reasons: ["WRONG_FRANCHISE_OWNER", "WRONG_REGION", "VALUE_THRESHOLD", "OUT_OF_OFFICE", "APPROVER_CHANGED_ROLE", "OTHER"],
  priorities: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
};

export const WAVES: WaveSummary[] = [
  { wave_id: "W-2026-24", name: "Wave 24 · NA → EMEA freeze", start_date: "2026-11-30", end_date: "2026-12-13", status: "ACTIVE", goal: "Ship the NA → EMEA backlog",
    capacity_value_usd: 2_500_000, capacity_requests: 12, committed_requests: 8, committed_value_usd: 1_900_000, completed_requests: 2, completed_value_usd: 400_000, by_column: { FINANCE: 3 }, days_left: 4 },
  { wave_id: "W-2026-26", name: "Wave 26 · APAC & LATAM", start_date: "2026-12-14", end_date: "2026-12-27", status: "PLANNED", goal: "Rebalance APAC",
    capacity_value_usd: 2_500_000, capacity_requests: 12, committed_requests: 1, committed_value_usd: 120_000, completed_requests: 0, completed_value_usd: 0, by_column: {}, days_left: null },
];

export function summary(over: Partial<RequestSummary> = {}): RequestSummary {
  return {
    request_id: "XFER-10042", title: "Cemented Knee System · NL-VNL → US-MEM", opportunity_id: "OPP-0007", sku: "ORT-KN-1042",
    product_name: "Cemented Knee System Size 4", franchise: "Orthopaedics", source_location: "NL-VNL", source_region: "EMEA",
    dest_location: "US-MEM", dest_region: "NA", quantity: 120, value_usd: 384_000, net_benefit_usd: 251_000, priority: "HIGH",
    status: "IN_REVIEW", column: "FINANCE", current_stage: "FINANCE", current_assignee: ref(P["sofia.marchetti"]!), sla_state: "warning",
    sla_due_at: "2099-01-01T00:00:00Z", wave_id: "W-2026-24", requester: ref(P["ethan.brooks"]!), created_at: "2026-12-06T09:00:00Z",
    submitted_at: "2026-12-06T10:00:00Z", updated_at: "2026-12-07T10:00:00Z", version: 7, comment_count: 3, open_questions: 1,
    routing_warnings: ["OUT_OF_OFFICE"], tags: [], ...over,
  };
}

export function card(over: Partial<BoardCard> = {}): BoardCard {
  return { ...summary(over), stages_done: 0, days_in_column: 2, ...over };
}

function step(over: Partial<ApprovalStep> & Pick<ApprovalStep, "stage" | "seq" | "assignee">): ApprovalStep {
  return {
    step_id: over.seq, original_assignee_email: null, assigned_via: "rule", rule_id: null, rule_version: 1, routing_warnings: [], status: "WAITING",
    sla_hours: 48, activated_at: null, sla_due_at: null, sla_state: "none", sla_used: null, decided_at: null, decided_by: null, decision_note: null, override: false, ...over,
  };
}

export const THREADS: Thread[] = [
  {
    root: { comment_id: 11, request_id: "XFER-10042", parent_id: null, thread_id: 11, author: ref(P["sofia.marchetti"]!), real_user: null,
      body: "@ethan.brooks what shelf life is left on the Venlo lots?", kind: "QUESTION", stage: "FINANCE", mentions: [email("ethan.brooks")],
      resolved: false, resolved_by: null, resolved_at: null, created_at: "2026-12-07T08:00:00Z", edited_at: null },
    replies: [
      { comment_id: 12, request_id: "XFER-10042", parent_id: 11, thread_id: 11, author: ref(P["ethan.brooks"]!), real_user: null,
        body: "Earliest lot expires in 5 months — checking the rest now.", kind: "COMMENT", stage: "FINANCE", mentions: [],
        resolved: false, resolved_by: null, resolved_at: null, created_at: "2026-12-07T09:00:00Z", edited_at: null },
    ],
  },
  {
    root: { comment_id: 10, request_id: "XFER-10042", parent_id: null, thread_id: 10, author: ref(P["sam.okafor"]!), real_user: null,
      body: "Finance routed to Sofia Marchetti — Lukas Brenner is out of office.", kind: "SYSTEM", stage: "FINANCE", mentions: [],
      resolved: false, resolved_by: null, resolved_at: null, created_at: "2026-12-06T10:00:00Z", edited_at: null },
    replies: [],
  },
];

export const OPPORTUNITY: Opportunity = {
  opportunity_id: "OPP-0001", sku: "NEU-FD-1081", product_name: "Delivery Microcatheter Size 5", franchise: "Neurovascular", product_family: "Flow Diverters",
  source_location: "US-MEM", source_region: "NA", dest_location: "GB-MKY", dest_region: "EMEA", transferable_units: 157, unit_cost_usd: 5294.2,
  value_usd: 831_189.4, source_days_of_supply: 171.56, dest_days_of_supply: 7.42, months_to_expiry: 5, freight_est_usd: 19_948.55, duty_est_usd: 14_130.22,
  write_off_avoided_usd: 664_951.52, net_benefit_usd: 630_872.75, lead_time_days: 12, registered_in_dest: true, export_control: "EAR99", score: 100,
  rationale: "Memphis holds 172 days of supply while Milton Keynes is at 7 days.", as_of: "2026-12-07", request_id: null, request_status: null,
};

export function detail(over: Partial<RequestDetail> = {}): RequestDetail {
  return {
    ...summary(over),
    product_family: "Knee Systems", unit_cost_usd: 3200, freight_est_usd: 9_000, duty_est_usd: 4_000, write_off_avoided_usd: 264_000,
    months_to_expiry: 5, registered_in_dest: true, export_control: "EAR99", need_by_date: "2026-12-20",
    justification: "Venlo is overstocked ahead of expiry; Memphis is short for Q1 surgeries.", approved_at: null, completed_at: null,
    steps: [
      step({ stage: "FINANCE", seq: 1, assignee: ref(P["sofia.marchetti"]!), original_assignee_email: email("lukas.brenner"), assigned_via: "delegate_ooo",
        rule_id: "RR-FIN-002", routing_warnings: ["OUT_OF_OFFICE"], status: "PENDING", activated_at: "2026-12-06T10:00:00Z", sla_due_at: "2099-01-01T00:00:00Z", sla_state: "warning", sla_used: 0.8 }),
      step({ stage: "TRADE", seq: 2, assignee: ref(P["james.oconnor"]!), rule_id: "RR-TRD-001" }),
      step({ stage: "IBP", seq: 3, assignee: ref(P["tom.becker"]!), rule_id: "RR-IBP-001", sla_hours: 24 }),
    ],
    threads: THREADS,
    activity: [
      { event_id: 501, occurred_at: "2026-12-06T10:00:00Z", request_id: "XFER-10042", actor: ref(P["ethan.brooks"]!), real_user: null, kind: "submit", summary: "Submitted for approval", payload: null },
      { event_id: 502, occurred_at: "2026-12-07T08:00:00Z", request_id: "XFER-10042", actor: ref(P["sofia.marchetti"]!), real_user: null, kind: "comment", summary: "Asked about shelf life", payload: null },
    ],
    reroutes: [
      { reroute_id: 1, request_id: "XFER-10042", stage: "FINANCE", from: ref(P["lukas.brenner"]!), to: ref(P["sofia.marchetti"]!), reason_code: "OUT_OF_OFFICE",
        reason_text: "Out of office until 18 Dec", rule_id: "RR-FIN-002", actor: "system", created_at: "2026-12-06T10:00:00Z", auto: true },
    ],
    sap_order: null,
    allowed_actions: ["approve", "reject", "request_info", "reroute", "nudge"],
    opportunity: null,
    ...over,
  };
}

export function board(cards: BoardCard[] = BOARD_CARDS): Board {
  const ids = ["DRAFT", "FINANCE", "TRADE", "IBP", "READY_FOR_SAP", "EXECUTION", "DONE", "CLOSED"] as const;
  const labels = { DRAFT: "Draft", FINANCE: "Finance", TRADE: "Trade", IBP: "IBP", READY_FOR_SAP: "Ready for SAP", EXECUTION: "In SAP / transit", DONE: "Received", CLOSED: "Closed" };
  const columns = ids.map((id) => {
    const cs = cards.filter((c) => c.column === id);
    return { id, label: labels[id], stage: id === "FINANCE" || id === "TRADE" || id === "IBP" ? id : null, cards: cs, count: cs.length, value_usd: cs.reduce((s, c) => s + c.value_usd, 0) };
  });
  return { columns, totals: { count: cards.length, value_usd: cards.reduce((s, c) => s + c.value_usd, 0) } };
}

export const BOARD_CARDS: BoardCard[] = [
  card({ request_id: "XFER-10050", title: "Draft — Vision lenses", column: "DRAFT", status: "DRAFT", current_stage: null, current_assignee: null, sla_state: "none", routing_warnings: [], comment_count: 0, open_questions: 0 }),
  card({ request_id: "XFER-10042" }),
  card({ request_id: "XFER-10043", title: "Surgery staplers to Venlo", franchise: "Surgery", column: "TRADE", current_stage: "TRADE", current_assignee: ref(P["james.oconnor"]!), stages_done: 1, sla_state: "breached", routing_warnings: [], comment_count: 1, open_questions: 0 }),
  card({ request_id: "XFER-10044", title: "Ready to ship", column: "READY_FOR_SAP", status: "READY_FOR_SAP", current_stage: null, current_assignee: null, stages_done: 3, sla_state: "none", routing_warnings: [] }),
  card({ request_id: "XFER-10045", title: "On the water", column: "EXECUTION", status: "IN_TRANSIT", current_stage: null, current_assignee: null, stages_done: 3, sla_state: "none", routing_warnings: [] }),
  card({ request_id: "XFER-10046", title: "Delivered", column: "DONE", status: "RECEIVED", current_stage: null, current_assignee: null, stages_done: 3, sla_state: "none", routing_warnings: [] }),
  card({ request_id: "XFER-10047", title: "Unregistered in Japan", column: "CLOSED", status: "REJECTED", current_stage: null, current_assignee: null, stages_done: 1, sla_state: "none", routing_warnings: [] }),
];

export const DECISIONS: RouteDecision[] = [
  { stage: "FINANCE", seq: 1, assignee_email: email("sofia.marchetti"), assignee_name: "Sofia Marchetti", assigned_via: "delegate_ooo", rule_id: "RR-FIN-002", rule_version: 1,
    sla_hours: 48, warnings: [{ code: "OUT_OF_OFFICE", message: "Lukas Brenner is out of office until 18 Dec" }],
    explanation: "RR-FIN-002 (Orthopaedics · EMEA → any) → Lukas Brenner, out of office until 18 Dec → delegate Sofia Marchetti", candidates: [] },
  { stage: "TRADE", seq: 2, assignee_email: email("james.oconnor"), assignee_name: "James O'Connor", assigned_via: "rule", rule_id: "RR-TRD-001", rule_version: 1,
    sla_hours: 48, warnings: [], explanation: "RR-TRD-001 (any → NA) → James O'Connor", candidates: [] },
  { stage: "IBP", seq: 3, assignee_email: email("tom.becker"), assignee_name: "Tom Becker", assigned_via: "rule", rule_id: "RR-IBP-001", rule_version: 1,
    sla_hours: 24, warnings: [], explanation: "RR-IBP-001 (Orthopaedics → NA) → Tom Becker", candidates: [] },
];

export const BRIEF: Brief = { markdown: "## What\n- **120 units** of `ORT-KN-1042`\n- Saves $251k\n\n## Risks\n1. Expiry in 5 months", source: "llm", model: "databricks-claude-sonnet-5", generated_at: "2026-12-07T10:00:00Z" };

export function inbox(over: Partial<Inbox> = {}): Inbox {
  const s = summary();
  return {
    approvals: [
      { request: summary({ request_id: "XFER-10060", title: "On-track approval", sla_state: "ok", sla_due_at: "2099-03-01T00:00:00Z", version: 3 }),
        step: step({ stage: "FINANCE", seq: 1, assignee: ref(P["sofia.marchetti"]!), status: "PENDING", sla_state: "ok", sla_due_at: "2099-03-01T00:00:00Z", rule_id: "RR-FIN-006" }), reason: "Finance approval" },
      { request: summary({ request_id: "XFER-10061", title: "Breached approval", sla_state: "breached", sla_due_at: "2026-12-01T00:00:00Z", version: 5 }),
        step: step({ stage: "FINANCE", seq: 1, assignee: ref(P["sofia.marchetti"]!), status: "PENDING", sla_state: "breached", sla_due_at: "2026-12-01T00:00:00Z", assigned_via: "delegate_ooo", rule_id: "RR-FIN-002" }), reason: "Delegated: Lukas Brenner is out of office" },
    ],
    info_requests: [],
    mentions: [
      { notification_id: 900, recipient_email: email("sofia.marchetti"), request_id: s.request_id, kind: "MENTION", title: "Ethan Brooks mentioned you", body: "@sofia.marchetti lots are fine", actor: ref(P["ethan.brooks"]!), created_at: "2026-12-07T09:00:00Z", read_at: null },
    ],
    counts: { approvals: 2, info_requests: 0, mentions: 1, breached: 1 },
    ...over,
  };
}

/** The identity / reference / directory reads every page makes, plus defaults for the workflow endpoints. */
export function baseRoutes(me: Me = meAs(P["sofia.marchetti"]!), extra: Record<string, Fixture> = {}): Record<string, Fixture> {
  return {
    "/api/me": me,
    "/api/reference": env(REFERENCE),
    "/api/people": env(PEOPLE),
    "/api/waves": env(WAVES),
    "/api/routing/preview": { decisions: DECISIONS, source: "lakebase" },
    "/api/requests/XFER-10042/presence": { viewers: [{ email: email("sofia.marchetti"), display_name: "Sofia Marchetti", since: "2026-12-07T10:00:00Z" }, { email: email("sam.okafor"), display_name: "Sam Okafor", since: "2026-12-07T10:00:00Z" }] },
    "/api/requests/XFER-10042/brief": BRIEF,
    "/api/requests/XFER-10042": env(detail()),
    ...extra,
  };
}

type Call = [RequestInfo | URL, RequestInit | undefined];
/** Calls of the stubbed fetch matching method + URL prefix. */
export function callsTo(fn: { mock: { calls: unknown[][] } }, method: string, prefix: string): Call[] {
  return (fn.mock.calls as Call[]).filter(([u, init]) => (init?.method ?? "GET") === method && String(u).startsWith(prefix));
}
export function bodyOf(c: Call): Record<string, unknown> {
  return JSON.parse(String(c[1]?.body ?? "{}")) as Record<string, unknown>;
}
export function headerOf(c: Call, name: string): string | undefined {
  const h = (c[1]?.headers ?? {}) as Record<string, string>;
  const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? h[k] : undefined;
}
