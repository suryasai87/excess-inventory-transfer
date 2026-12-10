// Test-only fixtures for the FE-B pages (imported by *.test.tsx only — never by app code).
// Every builder returns a value typed against lib/types.ts so a contract change breaks the tests.
import type {
  ActivityEvent, Me, Opportunity, Person, PersonRef, Reference, RequestDetail, RequestSummary, WaveSummary,
} from "../../lib/types";
import { env, Fixture } from "../../test/render";

const DOMAIN = "halcyon-medtech.example";

export function person(local: string, display_name: string, title = ""): PersonRef {
  return { email: `${local}@${DOMAIN}`, display_name, title, avatar_hue: 200 };
}

export const SAM = person("sam.okafor", "Sam Okafor", "Demand CoE Lead");
export const ETHAN = person("ethan.brooks", "Ethan Brooks", "Demand Planner");
export const DANA = person("dana.whitfield", "Dana Whitfield", "Finance Controller — Orthopaedics NA");

export const ME_COORDINATOR: Me = {
  email: SAM.email, real_email: `demo.user@${DOMAIN}`, display_name: "Sam Okafor", acting_as: null, person: null,
  roles: ["coordinator"], is_admin: false, is_coordinator: true, can_coordinate: true, demo_personas: true, kiosk: false,
};

export const ME_VIEWER: Me = {
  email: `viewer@${DOMAIN}`, real_email: `viewer@${DOMAIN}`, display_name: "Viewer", acting_as: null, person: null,
  roles: [], is_admin: false, is_coordinator: false, can_coordinate: false, demo_personas: true, kiosk: false,
};

export const REFERENCE: Reference = {
  company: "Halcyon MedTech (synthetic)",
  email_domain: DOMAIN,
  stages: [
    { stage: "FINANCE", seq: 1, label: "Finance", default_sla_hours: 48, checks: "Inter-company margin, transfer price, P&L owner sign-off" },
    { stage: "TRADE", seq: 2, label: "Trade compliance", default_sla_hours: 48, checks: "Destination registration, HS code, export class, incoterms" },
    { stage: "IBP", seq: 3, label: "IBP", default_sla_hours: 24, checks: "Supply / demand balance at both ends, inbound POs, allocation" },
  ],
  franchises: ["Cardiovascular", "Neurovascular", "Orthopaedics", "Surgery", "Vision"],
  regions: ["NA", "EMEA", "APAC", "LATAM"],
  locations: [
    { location_id: "US-MEM", location_name: "Memphis Distribution Center", country: "US", region: "NA" },
    { location_id: "NL-VNL", location_name: "Venlo Distribution Center", country: "NL", region: "EMEA" },
  ],
  reroute_reasons: ["WRONG_FRANCHISE_OWNER", "WRONG_REGION", "VALUE_THRESHOLD", "OUT_OF_OFFICE", "APPROVER_CHANGED_ROLE", "OTHER"],
  priorities: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
};

export const PEOPLE: Person[] = [
  {
    email: SAM.email, display_name: SAM.display_name, title: "Demand CoE Lead", function: "COE", franchise: null, region: null, active: true,
    ooo_from: null, ooo_to: null, delegate_email: null, is_synthetic: true, avatar_hue: 200,
  },
  {
    email: ETHAN.email, display_name: ETHAN.display_name, title: "Demand Planner", function: "DEMAND", franchise: null, region: "NA", active: true,
    ooo_from: null, ooo_to: null, delegate_email: null, is_synthetic: true, avatar_hue: 120,
  },
];

/** /api/me, /api/reference, /api/people for AppStateProvider. */
export function baseRoutes(me: Me = ME_COORDINATOR): Record<string, Fixture> {
  return { "/api/me": me, "/api/reference": env(REFERENCE), "/api/people": env(PEOPLE) };
}

export function opportunity(over: Partial<Opportunity> = {}): Opportunity {
  return {
    opportunity_id: "OPP-0001", sku: "NEU-FD-1081", product_name: "Delivery Microcatheter Size 5", franchise: "Neurovascular",
    product_family: "Flow Diverters", source_location: "US-MEM", source_region: "NA", dest_location: "GB-MKY", dest_region: "EMEA",
    transferable_units: 157, unit_cost_usd: 5294.2, value_usd: 831189.4, source_days_of_supply: 171.56, dest_days_of_supply: 7.42,
    months_to_expiry: 5, freight_est_usd: 19948.55, duty_est_usd: 14130.22, write_off_avoided_usd: 664951.52, net_benefit_usd: 630872.75,
    lead_time_days: 12, registered_in_dest: true, export_control: "EAR99", score: 100,
    rationale: "Memphis Distribution Center holds 172 days of supply while Milton Keynes is at 7 days.",
    as_of: "2026-12-07", request_id: null, request_status: null,
    ...over,
  };
}

export function requestSummary(over: Partial<RequestSummary> = {}): RequestSummary {
  return {
    request_id: "XFER-10001", title: "Microcatheters Memphis → Milton Keynes", opportunity_id: "OPP-0001", sku: "NEU-FD-1081",
    product_name: "Delivery Microcatheter Size 5", franchise: "Neurovascular", source_location: "US-MEM", source_region: "NA",
    dest_location: "GB-MKY", dest_region: "EMEA", quantity: 157, value_usd: 120000, net_benefit_usd: 80000, priority: "HIGH",
    status: "IN_REVIEW", column: "FINANCE", current_stage: "FINANCE", current_assignee: DANA, sla_state: "ok", sla_due_at: "2026-12-10T12:00:00Z",
    wave_id: null, requester: ETHAN, created_at: "2026-12-05T09:00:00Z", submitted_at: "2026-12-05T09:05:00Z", updated_at: "2026-12-06T10:00:00Z",
    version: 3, comment_count: 2, open_questions: 0, routing_warnings: [], tags: [],
    ...over,
  };
}

export function requestDetail(s: RequestSummary): RequestDetail {
  return {
    ...s,
    product_family: "Flow Diverters", unit_cost_usd: 764.33, freight_est_usd: 3000, duty_est_usd: 2000, write_off_avoided_usd: 85000,
    months_to_expiry: 5, registered_in_dest: true, export_control: "EAR99", need_by_date: null, justification: "Expiry risk at the source.",
    approved_at: null, completed_at: null, steps: [], threads: [], activity: [], reroutes: [], sap_order: null, allowed_actions: [], opportunity: null,
  };
}

export function activity(event_id: number, over: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    event_id, occurred_at: "2026-12-07T08:00:00Z", request_id: "XFER-10001", actor: DANA, real_user: null,
    kind: "approve", summary: "approved Finance for XFER-10001", payload: null,
    ...over,
  };
}

export function wave(over: Partial<WaveSummary> = {}): WaveSummary {
  return {
    wave_id: "W-50", name: "Wave 50", start_date: "2026-12-07", end_date: "2026-12-20", status: "ACTIVE",
    goal: "Ship the NA → EMEA backlog before the December freeze", capacity_value_usd: 2500000, capacity_requests: 12,
    committed_requests: 8, committed_value_usd: 1800000, completed_requests: 2, completed_value_usd: 400000,
    by_column: { FINANCE: 3, TRADE: 2, DONE: 2, READY_FOR_SAP: 1 }, days_left: 11,
    ...over,
  };
}
