// Draft → Finance → Trade → IBP → SAP → Received: a compact progress strip plus one row per approval stage with
// who holds it, how they were chosen (rule / delegate / backup / fallback / reroute / override), SLA and decision.
import { Check, Pause, X } from "lucide-react";
import { Fragment } from "react";
import { PersonChip, StageBadge, STAGE_COLOR, STAGE_LABEL, STAGES } from "../../components/domain";
import { StatusChip } from "../../components/StatusChip";
import { useAppState } from "../../context/AppState";
import { ago, dateTime } from "../../lib/format";
import type { ApprovalStep, RequestDetail, Stage } from "../../lib/types";
import { AssignedViaBadge, RoutingWarnings, SafeSla } from "./Badges";

type NodeState = "done" | "current" | "paused" | "failed" | "skipped" | "todo";
interface Node { key: string; label: string; color: string; state: NodeState; sub?: string }

const AFTER_APPROVAL = ["READY_FOR_SAP", "SAP_POSTED", "IN_TRANSIT", "RECEIVED"];

function stepState(s: ApprovalStep | undefined, status: string): NodeState {
  if (!s) return AFTER_APPROVAL.includes(status) ? "done" : status === "CANCELLED" ? "skipped" : "todo";
  switch (s.status) {
    case "APPROVED": return "done";
    case "PENDING": return "current";
    case "INFO_REQUESTED": return "paused";
    case "REJECTED": return "failed";
    case "SKIPPED": return "skipped";
    default: return status === "CANCELLED" || status === "REJECTED" ? "skipped" : "todo";
  }
}

export function buildNodes(d: RequestDetail): Node[] {
  const st = d.status;
  const nodes: Node[] = [{
    key: "DRAFT", label: "Draft", color: "hsl(var(--muted-foreground))",
    state: st === "DRAFT" ? "current" : "done", sub: d.submitted_at ? `submitted ${ago(d.submitted_at)}` : st === "DRAFT" ? "not submitted" : undefined,
  }];
  for (const stage of STAGES) {
    const s = d.steps.find((x) => x.stage === stage);
    nodes.push({ key: stage, label: stage === "TRADE" ? "Trade" : STAGE_LABEL[stage], color: STAGE_COLOR[stage], state: stepState(s, st), sub: s?.assignee.display_name });
  }
  const closed = st === "REJECTED" || st === "CANCELLED";
  nodes.push({
    key: "SAP", label: "SAP", color: "hsl(var(--stage-sap))",
    state: st === "READY_FOR_SAP" ? "current" : ["SAP_POSTED", "IN_TRANSIT", "RECEIVED"].includes(st) ? "done" : closed ? "skipped" : "todo",
    sub: d.sap_order?.sto_number ?? (st === "READY_FOR_SAP" ? "ready to send" : undefined),
  });
  nodes.push({
    key: "RECEIVED", label: "Received", color: "hsl(var(--success))",
    state: st === "RECEIVED" ? "done" : st === "IN_TRANSIT" || st === "SAP_POSTED" ? "current" : closed ? "skipped" : "todo",
    sub: st === "IN_TRANSIT" ? "in transit" : st === "SAP_POSTED" ? "awaiting goods issue" : d.completed_at && st === "RECEIVED" ? ago(d.completed_at) : undefined,
  });
  return nodes;
}

function Dot({ n }: { n: Node }) {
  const filled = n.state === "done";
  const ring = n.state === "current" || n.state === "paused";
  const failed = n.state === "failed";
  return (
    <span className={`relative grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 ${n.state === "skipped" ? "border-dashed opacity-50" : ""}`}
      style={{ borderColor: failed ? "hsl(var(--destructive))" : n.state === "todo" ? "hsl(var(--border))" : n.color, background: filled ? n.color : failed ? "hsl(var(--destructive) / 0.15)" : "transparent" }}>
      {filled && <Check size={13} strokeWidth={3} className="text-background" />}
      {failed && <X size={13} strokeWidth={3} className="text-destructive" />}
      {n.state === "paused" && <Pause size={11} strokeWidth={3} style={{ color: n.color }} />}
      {n.state === "current" && <span className="h-2 w-2 rounded-full" style={{ background: n.color }} />}
      {ring && <span className="absolute inset-[-5px] animate-[pulse-ring_2s_ease-out_infinite] rounded-full border" style={{ borderColor: n.color }} aria-hidden="true" />}
    </span>
  );
}

const STATE_TEXT: Record<NodeState, string> = { done: "done", current: "in progress", paused: "waiting for info", failed: "rejected", skipped: "skipped", todo: "not started" };

export function ApprovalStepper({ detail }: { detail: RequestDetail }) {
  const nodes = buildNodes(detail);
  return (
    <div data-testid="approval-stepper" className="space-y-3">
      <ol className="flex items-start" aria-label="Approval progress">
        {nodes.map((n, i) => (
          <Fragment key={n.key}>
            <li className="flex min-w-0 flex-1 flex-col items-center text-center" data-testid="stepper-node" data-node={n.key} data-state={n.state}>
              <Dot n={n} />
              <span className="mt-1 text-ui-2xs font-bold uppercase tracking-wide">{n.label}</span>
              <span className="sr-only">{STATE_TEXT[n.state]}</span>
              {n.sub && <span className="w-full truncate px-0.5 text-ui-2xs text-muted-foreground">{n.sub}</span>}
            </li>
            {i < nodes.length - 1 && (
              <li aria-hidden="true" className="mt-3 h-0.5 min-w-3 flex-[0.6] rounded-full"
                style={{ background: n.state === "done" ? `linear-gradient(90deg, ${n.color}, ${nodes[i + 1]!.state === "todo" ? "hsl(var(--border))" : nodes[i + 1]!.color})` : "hsl(var(--border))" }} />
            )}
          </Fragment>
        ))}
      </ol>
      <div className="space-y-2">
        {STAGES.map((stage) => <StageRow key={stage} stage={stage} step={detail.steps.find((s) => s.stage === stage)} draft={detail.status === "DRAFT"} />)}
      </div>
    </div>
  );
}

function StageRow({ stage, step, draft }: { stage: Stage; step?: ApprovalStep; draft: boolean }) {
  const { people } = useAppState();
  const nameOf = (email: string | null | undefined) => (email ? people.find((p) => p.email === email)?.display_name ?? email.split("@")[0] : null);
  const c = STAGE_COLOR[stage];
  if (!step) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-dashed border-border px-3 py-2" data-testid="stage-row" data-stage={stage}>
        <StageBadge stage={stage} short={false} />
        <span className="text-ui-xs text-muted-foreground">{draft ? "Routed by the engine when the request is submitted — see the preview in the Routing tab." : "No step recorded for this stage."}</span>
      </div>
    );
  }
  const original = step.original_assignee_email && step.original_assignee_email !== step.assignee.email ? nameOf(step.original_assignee_email) : null;
  const active = step.status === "PENDING" || step.status === "INFO_REQUESTED";
  const decided = step.decided_at && (step.status === "APPROVED" || step.status === "REJECTED");
  return (
    <div className={`relative overflow-hidden rounded-lg border bg-background/40 py-2 pl-4 pr-3 ${active ? "border-foreground/20" : "border-border/80"}`} data-testid="stage-row" data-stage={stage} data-status={step.status}>
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: c, opacity: step.status === "WAITING" || step.status === "SKIPPED" ? 0.35 : 1 }} aria-hidden="true" />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StageBadge stage={stage} short={false} />
        <StatusChip status={step.status} />
        {active && <SafeSla state={step.sla_state} dueAt={step.sla_due_at} />}
        {typeof step.sla_hours === "number" && <span className="font-mono text-ui-2xs text-muted-foreground" title="SLA for this stage">{step.sla_hours} h SLA</span>}
        {step.override && <StatusChip status="OVERRIDE" tone="violet" label="override" />}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <PersonChip person={step.assignee} size={24} showTitle />
        <AssignedViaBadge via={step.assigned_via} ruleId={step.rule_id} />
        {step.rule_id && <span className="font-mono text-ui-2xs text-muted-foreground" data-testid="rule-id">{step.rule_id}{step.rule_version ? ` v${step.rule_version}` : ""}</span>}
        {original && <span className="text-ui-2xs text-muted-foreground">rule owner: <span className="font-semibold">{original}</span></span>}
      </div>
      {step.routing_warnings.length > 0 && <div className="mt-1.5"><RoutingWarnings warnings={step.routing_warnings} compact /></div>}
      {decided && (
        <div className="mt-1.5 text-ui-xs">
          <span className={step.status === "APPROVED" ? "text-success" : "text-destructive"}>
            {step.status === "APPROVED" ? "Approved" : "Rejected"}
          </span>
          {step.decided_by && <> by <span className="font-semibold">{nameOf(step.decided_by)}</span></>}
          <span className="text-muted-foreground" title={dateTime(step.decided_at)}> · {ago(step.decided_at)}</span>
          {step.decision_note && <p className="mt-1 border-l-2 border-border pl-2 italic text-muted-foreground">“{step.decision_note}”</p>}
        </div>
      )}
    </div>
  );
}
