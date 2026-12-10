// Workflow actions: the action bar renders ONLY what the server says the acting identity may do
// (RequestDetail.allowed_actions); every action goes through a confirm dialog that POSTs
// /api/requests/{id}/actions with expected_version and one Idempotency-Key per confirmation (reused on retry).
import {
  Ban, BellRing, CalendarRange, Check, CircleX, MessageCircleQuestion, PackageCheck, Reply, Send, Ship, Shuffle, Truck,
} from "lucide-react";
import { ReactNode, useMemo, useState } from "react";
import { SimulatedSapTag, STAGE_LABEL, STAGE_SHORT, STAGES } from "../../components/domain";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { apiSend, newIdempotencyKey } from "../../lib/api";
import type { ApprovalStep, Person, RequestDetail, RequestSummary, RerouteReason, Stage, Thread, WorkflowAction } from "../../lib/types";
import { describeWriteError, WriteError } from "./errors";
import { useWaves } from "./hooks";
import { ACTION_LABEL, ACTION_ORDER, actingName, REROUTE_REASON_LABEL, SAP_ACTIONS, stageRegion } from "./labels";
import { Modal } from "./Layer";
import { handleOf, MentionTextarea } from "./MentionTextarea";
import { activeStep, normalizeDetail } from "./normalize";
import { RoutingPreviewPanel } from "./RoutingPreview";

export const ACTION_ICON: Record<WorkflowAction, ReactNode> = {
  submit: <Send size={13} />, approve: <Check size={13} />, reject: <Ban size={13} />, request_info: <MessageCircleQuestion size={13} />,
  provide_info: <Reply size={13} />, reroute: <Shuffle size={13} />, nudge: <BellRing size={13} />, send_to_sap: <Truck size={13} />,
  goods_issue: <Ship size={13} />, goods_receipt: <PackageCheck size={13} />, cancel: <CircleX size={13} />, assign_wave: <CalendarRange size={13} />,
};

type Variant = "primary" | "secondary" | "danger" | "cta";
const ACTION_VARIANT: Partial<Record<WorkflowAction, Variant>> = {
  submit: "primary", approve: "primary", provide_info: "primary", send_to_sap: "cta", goods_issue: "cta", goods_receipt: "cta",
  reject: "danger", cancel: "danger",
};

export function actionLabel(a: WorkflowAction, stage?: Stage | null): string {
  if (a === "approve" && stage) return `Approve ${STAGE_SHORT[stage]}`;
  return ACTION_LABEL[a];
}

/** Buttons for allowed_actions only, in a stable order. */
export function ActionBar({ detail, onAction, readOnlyReason }: { detail: RequestDetail; onAction: (a: WorkflowAction) => void; readOnlyReason?: string | null }) {
  const { me } = useAppState();
  const actions = ACTION_ORDER.filter((a) => detail.allowed_actions.includes(a));
  if (!actions.length) {
    return (
      <p className="text-ui-xs text-muted-foreground" data-testid="no-actions">
        {readOnlyReason ?? `Nothing for ${actingName(me)} to do on this request right now — comments are always open.`}
      </p>
    );
  }
  const primary = actions.filter((a) => ACTION_VARIANT[a] && ACTION_VARIANT[a] !== "danger");
  const rest = actions.filter((a) => !primary.includes(a));
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="action-bar" role="toolbar" aria-label="Workflow actions">
      {primary.map((a) => (
        <Button key={a} size="sm" variant={ACTION_VARIANT[a] ?? "secondary"} icon={ACTION_ICON[a]} onClick={() => onAction(a)} data-testid={`action-${a}`}>
          {actionLabel(a, detail.current_stage)}
        </Button>
      ))}
      {primary.length > 0 && rest.length > 0 && <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />}
      {rest.map((a) => (
        <Button key={a} size="sm" variant={a === "reject" || a === "cancel" ? "ghost" : "secondary"} icon={ACTION_ICON[a]} onClick={() => onAction(a)} data-testid={`action-${a}`}
          className={a === "reject" || a === "cancel" ? "text-destructive hover:bg-destructive/10" : ""}>
          {actionLabel(a, detail.current_stage)}
        </Button>
      ))}
    </div>
  );
}

export interface ActionDialogProps {
  /** null = closed */
  action: WorkflowAction | null;
  request: RequestSummary;
  /** full detail when known (drawer, board drop) — used for steps, questions, next approver */
  detail?: RequestDetail | null;
  /** the active approval step (defaults to the detail's) */
  step?: ApprovalStep | null;
  onClose: () => void;
  onDone: (detail: RequestDetail, action: WorkflowAction) => void;
  /** 409 version_conflict: the dialog closes; the parent reloads and tells the user */
  onConflict?: (e: WriteError) => void;
  /** 503: the store is down / kiosk — the parent shows its read-only banner */
  onStoreDown?: (e: WriteError) => void;
}

/** Confirm dialog for one workflow action. A fresh idempotency key per opening; retries in the same dialog reuse it. */
export function ActionDialog(p: ActionDialogProps) {
  const [session, setSession] = useState<{ action: WorkflowAction; key: string } | null>(null);
  const [prev, setPrev] = useState<WorkflowAction | null>(null);
  if (p.action !== prev) {
    setPrev(p.action);
    if (p.action) setSession({ action: p.action, key: newIdempotencyKey() });
  }
  const action = session?.action ?? null;
  const stage = (p.step ?? (p.detail ? activeStep(p.detail.steps) : null))?.stage ?? p.request.current_stage;
  return (
    <Modal open={!!p.action} onClose={p.onClose} testId="action-dialog" size={action === "submit" ? "lg" : "md"}
      icon={action ? <span className="text-primary">{ACTION_ICON[action]}</span> : null}
      title={action ? dialogTitle(action, stage) : ""}
      subtitle={<span><span className="font-mono">{p.request.request_id}</span> · {p.request.title}</span>}>
      {session && <ActionForm key={session.key} {...p} action={session.action} idemKey={session.key} />}
    </Modal>
  );
}

function dialogTitle(a: WorkflowAction, stage: Stage | null | undefined): string {
  switch (a) {
    case "approve": return stage ? `Approve ${STAGE_LABEL[stage]}` : "Approve";
    case "reject": return stage ? `Reject at ${STAGE_LABEL[stage]}` : "Reject";
    case "request_info": return "Ask the requester for information";
    case "provide_info": return "Answer the open question";
    case "reroute": return stage ? `Reroute the ${STAGE_LABEL[stage]} approval` : "Reroute approval";
    default: return ACTION_LABEL[a];
  }
}

const FIELD = "w-full rounded-lg border border-input bg-background/60 px-3 py-2 text-ui-sm outline-none focus:border-ring";
const LABEL = "mb-1 block text-ui-xs font-semibold";

function openQuestion(threads: Thread[], stage: Stage | null | undefined): Thread | null {
  const open = threads.filter((t) => t.root.kind === "QUESTION" && !t.root.resolved);
  return open.find((t) => t.root.stage === stage) ?? open[open.length - 1] ?? null;
}

function ActionForm({ action, idemKey, request, detail, step: stepProp, onClose, onDone, onConflict, onStoreDown }: ActionDialogProps & { action: WorkflowAction; idemKey: string }) {
  const { me, people, reference } = useAppState();
  const waves = useWaves();
  const step = stepProp ?? (detail ? activeStep(detail.steps) : null);
  const stage = step?.stage ?? request.current_stage;
  const acting = actingName(me);

  const assigneePerson = step ? people.find((x) => x.email === step.assignee.email) : undefined;
  // approve / reject / request_info by someone who is neither the assignee nor their delegate = a coordinator override
  const isOverride = !!(me && step && (action === "approve" || action === "reject" || action === "request_info") && step.assignee.email && step.assignee.email !== me.email
    && assigneePerson?.delegate_email !== me.email);
  const question = action === "provide_info" && detail ? openQuestion(detail.threads, stage) : null;

  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [body, setBody] = useState(action === "request_info" && request.requester.email ? `@${handleOf(request.requester.email)} ` : "");
  const [toEmail, setToEmail] = useState("");
  const [reasonCode, setReasonCode] = useState<RerouteReason | "">("");
  const [waveId, setWaveId] = useState(request.wave_id ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<WriteError | null>(null);

  const reasonRequired = action === "reject" || action === "cancel" || ((action === "approve" || action === "request_info") && isOverride);
  const bodyRequired = action === "request_info" || action === "provide_info";
  const missing: string | null =
    reasonRequired && !reason.trim() ? (action === "reject" || action === "cancel" ? "A reason is required." : "An override reason is required.")
      : bodyRequired && !body.trim() ? (action === "request_info" ? "Write the question." : "Write the answer.")
        : action === "reroute" && !toEmail ? "Pick the person to route to."
          : action === "reroute" && !reasonCode ? "Pick a reason code."
            : null;

  const rerouteOptions = useMemo(() => rerouteCandidates(people, stage, request, step?.assignee.email), [people, stage, request, step?.assignee.email]);
  const nextStage = stage ? STAGES[STAGES.indexOf(stage) + 1] ?? null : null;
  const nextStep = nextStage && detail ? detail.steps.find((s) => s.stage === nextStage) : null;

  const confirm = async () => {
    if (missing || busy) return;
    setBusy(true);
    setErr(null);
    const payload: Record<string, unknown> = { action, expected_version: request.version };
    if (action === "approve") { if (note.trim()) payload.note = note.trim(); if (isOverride) payload.reason = reason.trim(); }
    if (action === "reject" || action === "cancel") payload.reason = reason.trim();
    if (bodyRequired) payload.body = body.trim();
    if (action === "request_info" && isOverride) payload.reason = reason.trim();
    if (action === "reroute") { payload.to_email = toEmail; payload.reason_code = reasonCode; if (reason.trim()) payload.reason = reason.trim(); }
    if (action === "assign_wave") payload.wave_id = waveId || null;
    try {
      const res = await apiSend<RequestDetail>("POST", `/requests/${encodeURIComponent(request.request_id)}/actions`, payload, { headers: { "Idempotency-Key": idemKey } });
      onDone(normalizeDetail(res), action);
      onClose();
    } catch (e) {
      const w = describeWriteError(e, acting);
      if (w.kind === "conflict") { onConflict?.(w); onClose(); return; }
      if (w.kind === "store") onStoreDown?.(w);
      setErr(w);
    } finally {
      setBusy(false);
    }
  };

  const overrideNote = isOverride ? (
    <div className="rounded-lg border border-violet/40 bg-violet/10 p-2.5 text-ui-xs leading-relaxed" data-testid="override-note">
      You are acting on behalf of <strong>{step?.assignee.display_name}</strong>. This is recorded as an <strong>override</strong> by {acting}{action === "reject" ? " — the reason below is the audit reason too" : ""}.
    </div>
  ) : null;

  const reasonField = (label: string, placeholder: string) => (
    <label className="block">
      <span className={LABEL}>{label} <span className="text-destructive">*</span></span>
      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className={FIELD} placeholder={placeholder} name="reason" data-autofocus="" data-testid="action-reason" maxLength={2000} />
    </label>
  );

  return (
    <form onSubmit={(e) => { e.preventDefault(); void confirm(); }} className="space-y-3" data-testid={`action-form-${action}`}>
      {action === "submit" && (
        <>
          <p className="text-ui-sm leading-relaxed text-muted-foreground">The routing engine assigns Finance → Trade → IBP from the routing rules and starts the Finance SLA clock. This is who it will pick:</p>
          <RoutingPreviewPanel input={request.franchise && request.source_region && request.dest_region ? { franchise: request.franchise, source_region: request.source_region, dest_region: request.dest_region, value_usd: request.value_usd } : null} debounceMs={0} />
        </>
      )}
      {action === "approve" && (
        <>
          <p className="text-ui-sm leading-relaxed text-muted-foreground">
            {stage === "IBP" || !nextStage ? "After this approval the request is Ready for SAP." : `It moves on to ${STAGE_LABEL[nextStage]}${nextStep?.assignee.display_name ? ` (${nextStep.assignee.display_name})` : ""}, whose SLA clock starts now.`}
          </p>
          {overrideNote}
          {isOverride && reasonField("Override reason", "e.g. Approver confirmed by phone; travelling without laptop")}
          <label className="block">
            <span className={LABEL}>Note <span className="font-normal text-muted-foreground">(optional, shown on the step)</span></span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={FIELD} name="note" data-autofocus={isOverride ? undefined : ""} data-testid="action-note" maxLength={2000} placeholder="e.g. Margin within transfer-price policy" />
          </label>
        </>
      )}
      {action === "reject" && (
        <>
          <p className="text-ui-sm leading-relaxed text-muted-foreground">Rejecting closes the request. The reason is posted to the conversation as a DECISION and the requester is notified.</p>
          {overrideNote}
          {reasonField("Reason", "e.g. Product is not registered in the destination market")}
        </>
      )}
      {action === "cancel" && (
        <>
          <p className="text-ui-sm leading-relaxed text-muted-foreground">Cancels the request; any open approval step is skipped. The opportunity becomes available for a new request.</p>
          {reasonField("Reason", "e.g. Demand recovered at the source site")}
        </>
      )}
      {action === "request_info" && (
        <>
          <p className="text-ui-sm leading-relaxed text-muted-foreground">Posts a QUESTION on this request{stage ? ` (tagged ${STAGE_SHORT[stage]})` : ""} and pauses the SLA clock until the requester answers. Mention anyone else with @.</p>
          <div>
            <span className={LABEL}>Question <span className="text-destructive">*</span></span>
            <MentionTextarea value={body} onChange={setBody} people={people} label="Question for the requester" rows={4} autoFocus testId="action-body" onSubmit={() => void confirm()} />
          </div>
          {overrideNote}
          {isOverride && reasonField("Override reason", "e.g. Asking on behalf of the approver while they are travelling")}
        </>
      )}
      {action === "provide_info" && (
        <>
          {question ? (
            <blockquote className="rounded-lg border-l-2 border-warning bg-warning/8 px-3 py-2 text-ui-sm" data-testid="open-question">
              <span className="mb-0.5 block text-ui-2xs font-bold uppercase tracking-wide text-warning">{question.root.author.display_name} asked</span>
              <span className="whitespace-pre-wrap">{question.root.body}</span>
            </blockquote>
          ) : <p className="text-ui-sm text-muted-foreground">Your answer resolves the open question and puts the step back with the approver.</p>}
          <div>
            <span className={LABEL}>Answer <span className="text-destructive">*</span></span>
            <MentionTextarea value={body} onChange={setBody} people={people} label="Answer" rows={4} autoFocus testId="action-body" onSubmit={() => void confirm()} />
          </div>
        </>
      )}
      {action === "reroute" && (
        <>
          <p className="text-ui-sm leading-relaxed text-muted-foreground">Moves the {stage ? STAGE_LABEL[stage] : "current"} step to someone else. The reason code feeds the routing insights, so repeated reroutes become a rule fix.</p>
          <label className="block">
            <span className={LABEL}>Route to <span className="text-destructive">*</span></span>
            <select name="to_email" value={toEmail} onChange={(e) => setToEmail(e.target.value)} className={FIELD} data-autofocus="" data-testid="reroute-to">
              <option value="">Select a {stage ? STAGE_SHORT[stage] : ""} approver…</option>
              {rerouteOptions.suggested.length > 0 && (
                <optgroup label={`Suggested for ${request.franchise} · ${stage ? stageRegion(stage, request) ?? "" : ""}`}>
                  {rerouteOptions.suggested.map((x) => <option key={x.email} value={x.email}>{personOption(x)}</option>)}
                </optgroup>
              )}
              {rerouteOptions.other.length > 0 && (
                <optgroup label={`Other ${stage ? STAGE_SHORT[stage] : ""} approvers`}>
                  {rerouteOptions.other.map((x) => <option key={x.email} value={x.email}>{personOption(x)}</option>)}
                </optgroup>
              )}
            </select>
          </label>
          <label className="block">
            <span className={LABEL}>Reason code <span className="text-destructive">*</span></span>
            <select name="reason_code" value={reasonCode} onChange={(e) => setReasonCode(e.target.value as RerouteReason | "")} className={FIELD} data-testid="reroute-reason-code">
              <option value="">Select why…</option>
              {(reference?.reroute_reasons?.length ? reference.reroute_reasons : (Object.keys(REROUTE_REASON_LABEL) as RerouteReason[])).map((r) => (
                <option key={r} value={r}>{REROUTE_REASON_LABEL[r] ?? r}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={LABEL}>Details <span className="font-normal text-muted-foreground">(optional)</span></span>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className={FIELD} name="reason" maxLength={2000} placeholder="e.g. Ortho EMEA moved to Sofia's team in the reorg" data-testid="reroute-text" />
          </label>
        </>
      )}
      {action === "nudge" && (
        <p className="text-ui-sm leading-relaxed text-muted-foreground">
          Sends {step?.assignee.display_name ? <strong className="text-foreground">{step.assignee.display_name}</strong> : "the approver"} a reminder notification. One nudge per step per hour.
        </p>
      )}
      {SAP_ACTIONS.includes(action) && (
        <div className="space-y-2">
          <SimulatedSapTag />
          <p className="text-ui-sm leading-relaxed text-muted-foreground">
            {action === "send_to_sap" && <>Creates a stock transport order (doc type UB) from <span className="font-mono">{request.source_location}</span> to <span className="font-mono">{request.dest_location}</span> for {request.quantity.toLocaleString("en-US")} units. The SAP connector is simulated — no real posting is made.</>}
            {action === "goods_issue" && <>Posts the goods issue at <span className="font-mono">{request.source_location}</span>: the shipment leaves the supplying plant and the request moves to In transit (it stays in the In SAP / transit column until goods receipt). Simulated SAP event.</>}
            {action === "goods_receipt" && <>Posts the goods receipt at <span className="font-mono">{request.dest_location}</span> and completes the transfer. Simulated SAP event.</>}
          </p>
        </div>
      )}
      {action === "assign_wave" && (
        <label className="block">
          <span className={LABEL}>Transfer wave</span>
          <select name="wave_id" value={waveId} onChange={(e) => setWaveId(e.target.value)} className={FIELD} data-autofocus="" data-testid="wave-select">
            <option value="">No wave (backlog)</option>
            {waves.list.filter((w) => w.status !== "CLOSED" || w.wave_id === request.wave_id).map((w) => (
              <option key={w.wave_id} value={w.wave_id} disabled={w.status === "CLOSED"}>{w.name} — {w.status.toLowerCase()}</option>
            ))}
          </select>
        </label>
      )}

      {err && (
        <div role="alert" data-testid="action-error" data-kind={err.kind}
          className={`rounded-lg border p-2.5 text-ui-xs leading-relaxed ${err.kind === "store" ? "border-warning/45 bg-warning/10" : "border-destructive/45 bg-destructive/10"}`}>
          <div className="font-semibold">{err.title}</div>
          {err.message && <div className="mt-0.5 text-muted-foreground">{err.message}</div>}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 pt-3">
        {missing && <span className="mr-auto text-ui-2xs text-muted-foreground" data-testid="action-missing">{missing}</span>}
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type="submit" variant={ACTION_VARIANT[action] ?? "primary"} disabled={!!missing || busy} icon={ACTION_ICON[action]} data-testid="action-confirm">
          {busy ? "Working…" : err && err.kind === "network" ? "Retry" : actionLabel(action, stage)}
        </Button>
      </div>
    </form>
  );
}

function personOption(p: Person): string {
  return `${p.display_name} — ${p.title}${p.out_of_office ? " (out of office)" : ""}`;
}

/** Active people whose function matches the stage; the ones covering this franchise / region first. */
export function rerouteCandidates(people: Person[], stage: Stage | null | undefined, req: { franchise?: string; source_region?: string; dest_region?: string }, exclude?: string) {
  if (!stage) return { suggested: [] as Person[], other: [] as Person[] };
  const region = stageRegion(stage, req);
  const pool = people.filter((p) => p.active !== false && p.function === stage && p.email !== exclude);
  const fits = (p: Person) => (!p.franchise || p.franchise === req.franchise) && (!p.region || p.region === region) && (!!p.franchise || !!p.region);
  const byName = (a: Person, b: Person) => a.display_name.localeCompare(b.display_name);
  return { suggested: pool.filter(fits).sort(byName), other: pool.filter((p) => !fits(p)).sort(byName) };
}

/** One-line confirmation after a successful action (drawer notice, board / inbox toasts). */
export function doneMessage(action: WorkflowAction, d: RequestDetail, before?: Stage | null): string {
  const stage = before ? STAGE_SHORT[before] : null;
  switch (action) {
    case "submit": return `Submitted — routed to ${d.current_assignee?.display_name ?? "Finance"} for Finance`;
    case "approve": return d.status === "READY_FOR_SAP" ? `Approved${stage ? ` ${stage}` : ""} — ready for SAP` : `Approved${stage ? ` ${stage}` : ""} — now with ${d.current_assignee?.display_name ?? "the next approver"}${d.current_stage ? ` (${STAGE_SHORT[d.current_stage]})` : ""}`;
    case "reject": return "Rejected — the requester has been notified";
    case "request_info": return "Question posted — the SLA clock is paused until the requester answers";
    case "provide_info": return "Answer posted — the step is back with the approver";
    case "reroute": return `Rerouted to ${d.current_assignee?.display_name ?? "the new approver"}`;
    case "nudge": return "Reminder sent to the approver";
    case "send_to_sap": return `STO ${d.sap_order?.sto_number ?? ""} created in SAP (simulated)`.replace("  ", " ");
    case "goods_issue": return "Goods issue posted (simulated) — in transit";
    case "goods_receipt": return "Goods receipt posted (simulated) — transfer complete";
    case "cancel": return "Request cancelled";
    case "assign_wave": return d.wave_id ? "Assigned to the wave" : "Moved to the backlog";
    default: return "Done";
  }
}
