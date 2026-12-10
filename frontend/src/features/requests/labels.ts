// Human wording for workflow codes — one place, so the board, drawer, inbox and modal explain things identically.
import type { AssignedVia, CommentKind, RerouteReason, RoutingWarningCode, Stage, WorkflowAction } from "../../lib/types";
import type { Tone } from "../../components/StatusChip";

export const ASSIGNED_VIA: Record<AssignedVia, { label: string; tone: Tone; explain: string }> = {
  rule: { label: "Rule", tone: "neutral", explain: "Matched the business-authored routing rule for this franchise, region and value band." },
  delegate_ooo: { label: "OOO delegate", tone: "warning", explain: "The rule's approver is out of office today, so the engine routed it to their named delegate instead of letting it sit." },
  backup_inactive: { label: "Backup (inactive owner)", tone: "warning", explain: "The rule still points at someone who is no longer active, so the engine used the rule's backup approver." },
  fallback_queue: { label: "CoE fallback queue", tone: "danger", explain: "No routing rule covers this combination, so it is parked with the Demand CoE queue owner, who routes it by hand." },
  reroute: { label: "Rerouted", tone: "info", explain: "An approver or CoE coordinator rerouted this step to a different person (see the Routing tab for the reason)." },
  override: { label: "Override", tone: "violet", explain: "A CoE coordinator or admin acted on the assignee's behalf, with a recorded reason." },
};

export const ASSIGNED_VIA_KEYS = Object.keys(ASSIGNED_VIA) as AssignedVia[];

export const WARNING_INFO: Record<RoutingWarningCode, { label: string; explain: string }> = {
  OUT_OF_OFFICE: { label: "Out-of-office approver — routed to delegate", explain: "The approver named by the rule is away today; the engine assigned their delegate so the SLA clock is not wasted." },
  INACTIVE_APPROVER: { label: "Inactive approver — routed to backup", explain: "The rule points at a person who left the role; the backup approver was assigned and an insight suggests fixing the rule." },
  ROUTING_GAP: { label: "No rule matched — CoE fallback queue", explain: "There is no routing rule for this franchise and region at this stage; the CoE queue owner was assigned." },
  AMBIGUOUS_RULES: { label: "Ambiguous rules — two owners claim this", explain: "Two rules with equal priority and specificity point at different approvers; the first one won. A rule owner should resolve the overlap." },
};

const WARNING_CODES = Object.keys(WARNING_INFO) as RoutingWarningCode[];

/** A routing warning string (a code or a free-text message) → label + explanation. */
export function describeWarning(w: string): { code: RoutingWarningCode | null; label: string; explain: string } {
  const code = WARNING_CODES.find((c) => c === w || w.startsWith(`${c}:`) || w.startsWith(`${c} `)) ?? null;
  if (code) {
    const rest = w.slice(code.length).replace(/^[:\s—-]+/, "").trim();
    return { code, label: WARNING_INFO[code].label, explain: rest || WARNING_INFO[code].explain };
  }
  return { code: null, label: w, explain: w };
}

export const REROUTE_REASON_LABEL: Record<RerouteReason, string> = {
  WRONG_FRANCHISE_OWNER: "Wrong franchise owner",
  WRONG_REGION: "Wrong region",
  VALUE_THRESHOLD: "Value threshold (delegation of authority)",
  OUT_OF_OFFICE: "Approver out of office",
  APPROVER_CHANGED_ROLE: "Approver changed role",
  OTHER: "Other",
};

export function rerouteReasonLabel(code: string | null | undefined): string {
  if (!code) return "—";
  return (REROUTE_REASON_LABEL as Record<string, string>)[code] ?? code.replace(/_/g, " ").toLowerCase();
}

export const KIND_TONE: Record<CommentKind, Tone> = {
  COMMENT: "neutral", QUESTION: "warning", ANSWER: "success", DECISION: "violet", SYSTEM: "info",
};

export const ACTION_LABEL: Record<WorkflowAction, string> = {
  submit: "Submit for approval",
  approve: "Approve",
  reject: "Reject",
  request_info: "Ask for info",
  provide_info: "Answer question",
  reroute: "Reroute",
  nudge: "Nudge approver",
  send_to_sap: "Send to SAP",
  goods_issue: "Post goods issue",
  goods_receipt: "Post goods receipt",
  cancel: "Cancel request",
  assign_wave: "Assign wave",
};

/** Order of the action bar: forward motion first, then collaboration, then housekeeping. */
export const ACTION_ORDER: WorkflowAction[] = [
  "submit", "approve", "provide_info", "send_to_sap", "goods_issue", "goods_receipt",
  "request_info", "reject", "reroute", "nudge", "assign_wave", "cancel",
];

export const SAP_ACTIONS: WorkflowAction[] = ["send_to_sap", "goods_issue", "goods_receipt"];

/** Region that decides each stage's owner (Finance = the shipping side; Trade and IBP = the receiving side). */
export function stageRegion(stage: Stage, req: { source_region?: string; dest_region?: string }): string | undefined {
  return stage === "FINANCE" ? req.source_region : req.dest_region;
}

/** Name of the acting identity, for "you can't do this as …" messages. */
export function actingName(me: { acting_as?: { display_name: string } | null; person?: { display_name: string } | null; display_name?: string | null; email?: string } | null): string {
  if (!me) return "the signed-in user";
  return me.acting_as?.display_name ?? me.person?.display_name ?? me.display_name ?? me.email ?? "the signed-in user";
}
