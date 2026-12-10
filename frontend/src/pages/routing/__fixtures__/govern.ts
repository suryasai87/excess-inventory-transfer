// Test fixtures for the Govern pages (Routing Rules, Admin). Typed against lib/types.ts so a contract change breaks
// the tests, not the demo. Synthetic people at the reserved .example domain.
import type {
  AccessList, AuditRow, CoverageCell, Health, Insight, Me, MisrouteCause, Person, Reference, RerouteEvent, RouteDecision,
  RoutingRule, RuleVersion, Stage, WorkspaceUser,
} from "../../../lib/types";

const D = "halcyon-medtech.example";
export const em = (local: string) => `${local}@${D}`;

function person(local: string, name: string, title: string, fn: Person["function"], extra: Partial<Person> = {}): Person {
  return {
    email: em(local), display_name: name, title, function: fn, franchise: null, region: null, active: true, ooo_from: null, ooo_to: null,
    delegate_email: null, is_synthetic: true, avatar_hue: (local.length * 37) % 360, out_of_office: false, ...extra,
  };
}

export const PEOPLE: Person[] = [
  person("ethan.brooks", "Ethan Brooks", "Demand Planner", "DEMAND", { region: "NA" }),
  person("sam.okafor", "Sam Okafor", "Demand CoE Lead (routing queue owner)", "COE"),
  person("dana.whitfield", "Dana Whitfield", "Finance Controller — Orthopaedics NA", "FINANCE", { franchise: "Orthopaedics", region: "NA" }),
  person("lukas.brenner", "Lukas Brenner", "Finance Controller — Orthopaedics EMEA", "FINANCE",
    { franchise: "Orthopaedics", region: "EMEA", ooo_from: "2026-12-05", ooo_to: "2026-12-18", delegate_email: em("sofia.marchetti"), out_of_office: true }),
  person("sofia.marchetti", "Sofia Marchetti", "Finance Controller — Surgery EMEA", "FINANCE", { franchise: "Surgery", region: "EMEA" }),
  person("priya.raman", "Priya Raman", "Finance Controller — Cardiovascular", "FINANCE", { franchise: "Cardiovascular" }),
  person("henrik.olsen", "Henrik Olsen", "Former Finance Controller — Cardiovascular EMEA (moved to Treasury)", "FINANCE",
    { franchise: "Cardiovascular", region: "EMEA", active: false }),
  person("aisha.bello", "Aisha Bello", "Finance Controller — Vision", "FINANCE", { franchise: "Vision" }),
  person("elena.kovacs", "Elena Kovacs", "VP Finance — MedTech", "FINANCE"),
  person("annelies.devries", "Annelies de Vries", "Trade Compliance — EMEA import", "TRADE", { region: "EMEA" }),
  person("ingrid.solberg", "Ingrid Solberg", "IBP Lead — Orthopaedics EMEA", "IBP", { franchise: "Orthopaedics", region: "EMEA" }),
  person("nina.patel", "Nina Patel", "IBP Lead — Surgery", "IBP", { franchise: "Surgery" }),
];
export const byEmail = (local: string) => PEOPLE.find((p) => p.email === em(local))!;
const ref = (local: string) => { const p = byEmail(local); return { email: p.email, display_name: p.display_name, title: p.title, avatar_hue: p.avatar_hue }; };

export function meOf(over: Partial<Me> = {}): Me {
  return {
    email: em("alex.admin"), real_email: em("alex.admin"), display_name: "Alex Admin", acting_as: null, person: null,
    roles: ["admin"], is_admin: true, is_coordinator: false, can_coordinate: true, demo_personas: true, kiosk: false, ...over,
  };
}
export const VIEWER: Me = meOf({ email: em("ethan.brooks"), real_email: em("ethan.brooks"), display_name: "Ethan Brooks", roles: [], is_admin: false, is_coordinator: false, can_coordinate: false, person: PEOPLE[0] });

export const REFERENCE: Reference = {
  company: "Halcyon MedTech (synthetic)", email_domain: D,
  stages: [
    { stage: "FINANCE", seq: 1, label: "Finance", default_sla_hours: 48, checks: "Inter-company margin, transfer price, P&L owner sign-off" },
    { stage: "TRADE", seq: 2, label: "Trade compliance", default_sla_hours: 48, checks: "Destination registration, HS code, export class, incoterms" },
    { stage: "IBP", seq: 3, label: "IBP", default_sla_hours: 24, checks: "Supply / demand balance at both ends, inbound POs, allocation" },
  ],
  franchises: ["Orthopaedics", "Surgery", "Cardiovascular", "Neurovascular", "Vision"],
  regions: ["NA", "EMEA", "APAC", "LATAM"],
  locations: [{ location_id: "US-MEM", location_name: "Memphis DC", country: "US", region: "NA" }],
  reroute_reasons: ["WRONG_FRANCHISE_OWNER", "WRONG_REGION", "VALUE_THRESHOLD", "OUT_OF_OFFICE", "APPROVER_CHANGED_ROLE", "OTHER"],
  priorities: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
};

function rule(id: string, stage: Stage, f: string, s: string, d: string, approver: string, extra: Partial<RoutingRule> = {}): RoutingRule {
  return {
    rule_id: id, stage, franchise: f, source_region: s, dest_region: d, min_value_usd: 0, max_value_usd: null,
    approver_email: em(approver), approver: ref(approver), backup_email: null, sla_hours: stage === "IBP" ? 24 : 48, priority: 100, active: true,
    notes: "", version: 1, updated_by: em("sam.okafor"), updated_at: "2026-11-20T09:00:00Z", flags: [], ...extra,
  };
}

export const RULES: RoutingRule[] = [
  rule("RR-FIN-001", "FINANCE", "Orthopaedics", "NA", "*", "dana.whitfield"),
  rule("RR-FIN-002", "FINANCE", "Orthopaedics", "EMEA", "*", "lukas.brenner", { backup_email: em("sofia.marchetti"), flags: ["OUT_OF_OFFICE"] }),
  rule("RR-FIN-010", "FINANCE", "Cardiovascular", "EMEA", "*", "henrik.olsen", { backup_email: em("priya.raman"), version: 3, flags: ["INACTIVE_APPROVER"],
    notes: "Owner moved to Treasury in Q3 — rule never updated" }),
  rule("RR-FIN-020", "FINANCE", "*", "*", "*", "elena.kovacs", { min_value_usd: 400000, priority: 10, notes: "Delegation of authority: any transfer ≥ $400k needs the VP Finance" }),
  rule("RR-TRD-002", "TRADE", "*", "*", "EMEA", "annelies.devries"),
  rule("RR-IBP-005", "IBP", "Surgery", "*", "EMEA", "ingrid.solberg", { flags: ["AMBIGUOUS_RULES"], notes: "Added during the EMEA reorg; overlaps RR-IBP-006" }),
  rule("RR-IBP-006", "IBP", "Surgery", "*", "EMEA", "nina.patel", { flags: ["AMBIGUOUS_RULES"] }),
];

const cell = (franchise: string, region: string, who: string, rule_id: string | null, warnings: CoverageCell["warnings"] = []): CoverageCell =>
  ({ franchise, region, assignee_email: em(who), assignee_name: byEmail(who).display_name, rule_id, warnings });

export const COVERAGE: Record<Stage, CoverageCell[]> = {
  FINANCE: [
    cell("Orthopaedics", "NA", "dana.whitfield", "RR-FIN-001"),
    cell("Orthopaedics", "EMEA", "sofia.marchetti", "RR-FIN-002", ["OUT_OF_OFFICE"]),
    cell("Cardiovascular", "EMEA", "priya.raman", "RR-FIN-010", ["INACTIVE_APPROVER"]),
    cell("Vision", "LATAM", "sam.okafor", null, ["ROUTING_GAP"]),
  ],
  TRADE: [cell("*", "EMEA", "annelies.devries", "RR-TRD-002")],
  IBP: [cell("Surgery", "EMEA", "ingrid.solberg", "RR-IBP-005", ["AMBIGUOUS_RULES"]), cell("Surgery", "NA", "nina.patel", "RR-IBP-006")],
};

export const INSIGHTS: Insight[] = [
  { insight_id: "INS-OOO-lukas", kind: "OUT_OF_OFFICE", severity: "low", stage: "FINANCE", rule_ids: ["RR-FIN-002"], title: "Lukas Brenner is out of office until 18 Dec",
    detail: "Orthopaedics EMEA Finance approvals go to his delegate Sofia Marchetti.", suggestion: null, affected_open_requests: ["XFER-10007"] },
  { insight_id: "INS-INACTIVE-RR-FIN-010", kind: "INACTIVE_APPROVER", severity: "high", stage: "FINANCE", rule_ids: ["RR-FIN-010"],
    title: "RR-FIN-010 points at an inactive approver", detail: "Henrik Olsen moved to Treasury; every Cardiovascular EMEA request falls back to the backup.",
    suggestion: { action: "update_rule", rule_id: "RR-FIN-010", changes: { approver_email: em("priya.raman") }, summary: "Make Priya Raman the approver of RR-FIN-010" },
    affected_open_requests: ["XFER-10012", "XFER-10019"] },
  { insight_id: "INS-AMBIG-RR-IBP-005", kind: "AMBIGUOUS_RULES", severity: "medium", stage: "IBP", rule_ids: ["RR-IBP-005", "RR-IBP-006"],
    title: "Two IBP rules claim Surgery → EMEA", detail: "Equal priority and specificity with different approvers.",
    suggestion: { action: "deactivate_rule", rule_id: "RR-IBP-005", changes: { active: false }, summary: "Deactivate RR-IBP-005 (the newer duplicate)" }, affected_open_requests: [] },
];

export const REROUTES: RerouteEvent[] = [
  { reroute_id: 1, request_id: "XFER-10007", stage: "FINANCE", from: ref("lukas.brenner"), to: ref("sofia.marchetti"), reason_code: "OUT_OF_OFFICE",
    reason_text: "Approver out of office", rule_id: "RR-FIN-002", actor: "routing-engine", created_at: "2026-12-08T08:00:00Z", auto: true },
  { reroute_id: 2, request_id: "XFER-10003", stage: "IBP", from: ref("ingrid.solberg"), to: ref("nina.patel"), reason_code: "WRONG_FRANCHISE_OWNER",
    reason_text: "Surgery planning sits with Nina", rule_id: "RR-IBP-005", actor: em("sam.okafor"), created_at: "2026-12-06T10:00:00Z", auto: false },
];

export const CAUSES: MisrouteCause[] = [
  { stage: "FINANCE", cause: "WRONG_FRANCHISE_OWNER", misroutes: 120, share: 0.4, avg_delay_days: 6.2 },
  { stage: "FINANCE", cause: "APPROVER_CHANGED_ROLE", misroutes: 60, share: 0.2, avg_delay_days: 9.1 },
  { stage: "IBP", cause: "OUT_OF_OFFICE", misroutes: 75, share: 0.25, avg_delay_days: 7.5 },
  { stage: "FINANCE", cause: "VALUE_THRESHOLD", misroutes: 45, share: 0.15, avg_delay_days: 8.0 },
];

export const HISTORY: RuleVersion[] = [
  { rule_id: "RR-FIN-010", version: 1, snapshot: { approver_email: em("henrik.olsen"), backup_email: null, sla_hours: 48, notes: "" },
    changed_by: em("sam.okafor"), real_user: null, changed_at: "2026-05-01T09:00:00Z", reason: "Initial load from the legacy routing sheet" },
  { rule_id: "RR-FIN-010", version: 2, snapshot: { approver_email: em("henrik.olsen"), backup_email: em("priya.raman"), sla_hours: 48, notes: "" },
    changed_by: em("sam.okafor"), real_user: null, changed_at: "2026-07-14T09:00:00Z", reason: "Add a backup for holiday cover" },
  { rule_id: "RR-FIN-010", version: 3, snapshot: { approver_email: em("henrik.olsen"), backup_email: em("priya.raman"), sla_hours: 48, notes: "Owner moved to Treasury in Q3 — rule never updated" },
    changed_by: em("julia.novak"), real_user: em("alex.admin"), changed_at: "2026-10-02T09:00:00Z", reason: "Flag the stale owner" },
];

function decision(stage: Stage, seq: number, who: string, via: RouteDecision["assigned_via"], rule_id: string | null, warnings: RouteDecision["warnings"], explanation: string,
  candidates: RouteDecision["candidates"]): RouteDecision {
  return { stage, seq, assignee_email: em(who), assignee_name: byEmail(who).display_name, assigned_via: via, rule_id, rule_version: rule_id ? 1 : null,
    sla_hours: stage === "IBP" ? 24 : 48, warnings, explanation, candidates };
}
export const PREVIEW: { decisions: RouteDecision[]; source: "lakebase" } = {
  source: "lakebase",
  decisions: [
    decision("FINANCE", 1, "sofia.marchetti", "delegate_ooo", "RR-FIN-002", [{ code: "OUT_OF_OFFICE", message: "Lukas Brenner is out of office until 18 Dec" }],
      "RR-FIN-002 (Orthopaedics · EMEA → any) → Lukas Brenner, out of office until 18 Dec → delegate Sofia Marchetti",
      [{ rule_id: "RR-FIN-002", approver_email: em("lukas.brenner"), priority: 100, specificity: 2 }]),
    decision("TRADE", 2, "annelies.devries", "rule", "RR-TRD-002", [], "RR-TRD-002 (any · any → EMEA) → Annelies de Vries",
      [{ rule_id: "RR-TRD-002", approver_email: em("annelies.devries"), priority: 100, specificity: 1 }]),
    decision("IBP", 3, "ingrid.solberg", "rule", "RR-IBP-002", [], "RR-IBP-002 (Orthopaedics · any → EMEA) → Ingrid Solberg",
      [{ rule_id: "RR-IBP-002", approver_email: em("ingrid.solberg"), priority: 100, specificity: 2 }, { rule_id: "RR-IBP-003", approver_email: em("nina.patel"), priority: 100, specificity: 1 }]),
  ],
};

// ---------------------------------------------------------------- admin
export const ACCESS: AccessList = {
  admins: [
    { email: em("alex.admin"), source: "deployer", granted_by: null, granted_at: null, reason: null, removable: false },
    { email: em("julia.novak"), source: "granted", granted_by: em("alex.admin"), granted_at: "2026-12-01T10:00:00Z", reason: "Runs the CoE routing reviews", removable: true },
  ],
  coordinators: [
    { email: em("sam.okafor"), source: "granted", granted_by: em("alex.admin"), granted_at: "2026-12-02T10:00:00Z", reason: "CoE queue owner", removable: true },
  ],
  store: { ok: true, error: null },
};

export const WORKSPACE_USERS: WorkspaceUser[] = [{ email: em("morgan.lee"), display_name: "Morgan Lee" }, { email: em("morgan.price"), display_name: null }];

export const AUDIT: AuditRow[] = [
  { audit_id: 41, occurred_at: "2026-12-08T09:30:00Z", actor: em("alex.admin"), action: "routing_rule.update", entity_type: "routing_rule", entity_id: "RR-FIN-010",
    before_value: { approver_email: em("henrik.olsen"), version: 3 }, after_value: { approver_email: em("priya.raman"), version: 4 }, reason: "Henrik moved to Treasury" },
  { audit_id: 40, occurred_at: "2026-12-07T15:00:00Z", actor: em("alex.admin"), action: "role.grant", entity_type: "app_role", entity_id: em("sam.okafor"),
    before_value: null, after_value: { role: "coordinator" }, reason: "CoE queue owner" },
];

export const HEALTH: Health = {
  status: "ok", version: "1.0.0", app_name: "excess-inventory-transfer",
  lakebase: { ok: true, latency_ms: 4.2, error: null }, warehouse: { ok: true, error: null },
  migrations: { status: "applied", applied: ["core_0001", "domain_0001_tables"], error: null },
  seed: { status: "seeded", counts: { person: 27, routing_rule: 30, transfer_request: 40 } },
  kiosk: false, demo_personas: true, ai_enabled: true,
};
