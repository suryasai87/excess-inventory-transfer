// Sprint-board drag and drop semantics: a card dropped on the NEXT column means that column's workflow action;
// everything else is rejected with a hint. The server still decides (allowed_actions) before anything is posted.
import { COLUMN_LABEL, STAGE_SHORT } from "../../components/domain";
import { ACTION_LABEL } from "../../features/requests/labels";
import { activeStep, COLUMN_ORDER } from "../../features/requests/normalize";
import type { ColumnId, Person, RequestDetail, RequestStatus, WorkflowAction } from "../../lib/types";

export type DropIntent = { kind: "noop" } | { kind: "action"; action: WorkflowAction } | { kind: "reject"; hint: string };

export const NEXT_COLUMN: Partial<Record<ColumnId, ColumnId>> = {
  DRAFT: "FINANCE", FINANCE: "TRADE", TRADE: "IBP", IBP: "READY_FOR_SAP", READY_FOR_SAP: "EXECUTION", EXECUTION: "DONE",
};

/** The action that moves a card forward from its column (EXECUTION depends on whether goods have left yet). */
export function forwardAction(card: { column: ColumnId; status: RequestStatus | string }): WorkflowAction | null {
  switch (card.column) {
    case "DRAFT": return "submit";
    case "FINANCE": case "TRADE": case "IBP": return "approve";
    case "READY_FOR_SAP": return "send_to_sap";
    case "EXECUTION": return card.status === "IN_TRANSIT" ? "goods_receipt" : "goods_issue";
    default: return null;
  }
}

export function dropIntent(card: { request_id: string; column: ColumnId; status: RequestStatus | string }, target: ColumnId): DropIntent {
  if (target === card.column) return { kind: "noop" };
  if (card.column === "DONE") return { kind: "reject", hint: "Received transfers are complete — nothing moves after goods receipt." };
  if (card.column === "CLOSED") return { kind: "reject", hint: "Closed requests (rejected or cancelled) can't be reopened — raise a new request from the opportunity." };
  if (target === "CLOSED") return { kind: "reject", hint: `To close ${card.request_id}, open it and use Reject (approvers) or Cancel (requester / CoE) — both need a reason.` };
  const next = NEXT_COLUMN[card.column];
  const action = forwardAction(card);
  if (next && target === next && action) return { kind: "action", action };
  if (COLUMN_ORDER.indexOf(target) < COLUMN_ORDER.indexOf(card.column)) {
    return { kind: "reject", hint: `Cards only move forward — a decision can't be undone by dragging. Open ${card.request_id} to comment, reroute or cancel.` };
  }
  return { kind: "reject", hint: `One step at a time — the next step for ${card.request_id} is ${next ? COLUMN_LABEL[next] : "—"}${action ? ` (${ACTION_LABEL[action].toLowerCase()})` : ""}.` };
}

/** Why the acting identity may not run `action` on this request, naming who can. */
export function notAllowedMessage(action: WorkflowAction, d: RequestDetail, people: Person[]): string {
  const requester = d.requester.display_name || "the requester";
  switch (action) {
    case "approve": {
      const step = activeStep(d.steps);
      if (!step) return `${d.request_id} has no approval waiting right now.`;
      if (step.status === "INFO_REQUESTED") return `${STAGE_SHORT[step.stage]} is waiting for information — ${requester} must answer the open question before it can be approved.`;
      const assignee = people.find((p) => p.email === step.assignee.email);
      const delegate = assignee?.out_of_office && assignee.delegate_email ? people.find((p) => p.email === assignee.delegate_email)?.display_name : null;
      return `Only ${step.assignee.display_name}${delegate ? ` (or their delegate ${delegate})` : ""} — or a CoE coordinator — can approve ${STAGE_SHORT[step.stage]}.`;
    }
    case "submit": return `Only the requester (${requester}) — or a CoE coordinator — can submit this draft.`;
    case "send_to_sap": return `Only the requester (${requester}) — or a CoE coordinator — can send this to SAP.`;
    case "goods_issue": return "Only a CoE coordinator can post the goods issue (simulated SAP event).";
    case "goods_receipt": return "Only a CoE coordinator can post the goods receipt (simulated SAP event).";
    default: return `You can't ${ACTION_LABEL[action].toLowerCase()} on this request.`;
  }
}
