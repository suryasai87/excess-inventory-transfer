// Tolerant readers: the UI must never crash on a partial payload (a degraded synthetic view, an older backend,
// a field that is not populated yet). Everything the workflow screens render goes through these.
import type {
  ApprovalStep, Board, BoardCard, BoardColumn, ColumnId, Inbox, InboxItem, Notification, PersonRef, Priority,
  RequestDetail, RequestSummary, SlaState, Stage, Thread, WorkflowAction,
} from "../../lib/types";

export const COLUMN_ORDER: ColumnId[] = ["DRAFT", "FINANCE", "TRADE", "IBP", "READY_FOR_SAP", "EXECUTION", "DONE", "CLOSED"];
const PRIORITIES: Priority[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];
const SLA: SlaState[] = ["ok", "warning", "breached", "paused", "none"];
const STAGES: Stage[] = ["FINANCE", "TRADE", "IBP"];

export const isPriority = (v: unknown): v is Priority => typeof v === "string" && (PRIORITIES as string[]).includes(v);
export const isSla = (v: unknown): v is SlaState => typeof v === "string" && (SLA as string[]).includes(v);
export const isStage = (v: unknown): v is Stage => typeof v === "string" && (STAGES as string[]).includes(v);

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export function personRef(v: unknown): PersonRef | null {
  const o = obj(v);
  const email = str(o.email);
  if (!email) return null;
  return { email, display_name: str(o.display_name) || email.split("@")[0], title: typeof o.title === "string" ? o.title : undefined, avatar_hue: typeof o.avatar_hue === "number" ? o.avatar_hue : undefined };
}

function step(v: unknown): ApprovalStep | null {
  const o = obj(v);
  if (!isStage(o.stage)) return null;
  return {
    ...(o as unknown as ApprovalStep),
    stage: o.stage,
    seq: num(o.seq, STAGES.indexOf(o.stage) + 1),
    assignee: personRef(o.assignee) ?? { email: "", display_name: "Unassigned" },
    routing_warnings: arr<string>(o.routing_warnings).filter((w) => typeof w === "string"),
    sla_state: isSla(o.sla_state) ? o.sla_state : "none",
    status: (str(o.status, "WAITING") as ApprovalStep["status"]),
  };
}

function thread(v: unknown): Thread | null {
  const o = obj(v);
  const root = obj(o.root);
  if (typeof root.comment_id !== "number") return null;
  const fix = (c: Obj) => ({ ...(c as unknown as Thread["root"]), author: personRef(c.author) ?? { email: "", display_name: "Unknown" }, body: str(c.body), mentions: arr<string>(c.mentions), kind: (str(c.kind, "COMMENT") as Thread["root"]["kind"]) });
  return { root: fix(root), replies: arr<Obj>(o.replies).filter((r) => typeof obj(r).comment_id === "number").map((r) => fix(obj(r))) };
}

export function normalizeSummary<T extends RequestSummary>(v: unknown): T {
  const o = obj(v);
  return {
    ...(o as unknown as T),
    request_id: str(o.request_id),
    title: str(o.title) || str(o.product_name) || str(o.request_id),
    sku: str(o.sku),
    product_name: str(o.product_name),
    franchise: str(o.franchise),
    source_location: str(o.source_location),
    source_region: str(o.source_region),
    dest_location: str(o.dest_location),
    dest_region: str(o.dest_region),
    quantity: num(o.quantity),
    value_usd: num(o.value_usd),
    net_benefit_usd: num(o.net_benefit_usd),
    status: str(o.status, "DRAFT") as RequestSummary["status"],
    column: (COLUMN_ORDER as string[]).includes(str(o.column)) ? (o.column as ColumnId) : "DRAFT",
    current_stage: isStage(o.current_stage) ? o.current_stage : null,
    current_assignee: personRef(o.current_assignee),
    sla_state: isSla(o.sla_state) ? o.sla_state : "none",
    sla_due_at: strOrNull(o.sla_due_at),
    wave_id: strOrNull(o.wave_id),
    requester: personRef(o.requester) ?? { email: "", display_name: "Unknown requester" },
    version: num(o.version, 0),
    comment_count: num(o.comment_count),
    open_questions: num(o.open_questions),
    routing_warnings: arr<string>(o.routing_warnings).filter((w) => typeof w === "string"),
    tags: arr<string>(o.tags),
  };
}

export function normalizeDetail(v: unknown): RequestDetail {
  const o = obj(v);
  const base = normalizeSummary<RequestDetail>(o);
  return {
    ...base,
    steps: arr(o.steps).map(step).filter((s): s is ApprovalStep => !!s).sort((a, b) => a.seq - b.seq),
    threads: arr(o.threads).map(thread).filter((t): t is Thread => !!t),
    activity: arr<RequestDetail["activity"][number]>(o.activity).filter((e) => !!e && typeof e === "object")
      .map((e) => ({ ...e, actor: personRef(e.actor) ?? { email: "", display_name: "System" }, summary: str(e.summary), kind: str(e.kind) })),
    reroutes: arr<RequestDetail["reroutes"][number]>(o.reroutes).filter((r) => !!r && typeof r === "object")
      .map((r) => ({ ...r, from: personRef(r.from) ?? { email: "", display_name: "—" }, to: personRef(r.to) ?? { email: "", display_name: "—" } })),
    sap_order: o.sap_order && typeof o.sap_order === "object" ? (o.sap_order as RequestDetail["sap_order"]) : null,
    allowed_actions: arr<WorkflowAction>(o.allowed_actions).filter((a) => typeof a === "string"),
    opportunity: o.opportunity && typeof o.opportunity === "object" ? (o.opportunity as RequestDetail["opportunity"]) : null,
    justification: str(o.justification),
    export_control: str(o.export_control),
    registered_in_dest: o.registered_in_dest !== false,
    months_to_expiry: typeof o.months_to_expiry === "number" ? o.months_to_expiry : null,
  };
}

function card(v: unknown): BoardCard {
  const o = obj(v);
  return { ...normalizeSummary<BoardCard>(o), stages_done: num(o.stages_done), days_in_column: num(o.days_in_column) };
}

export function normalizeBoard(v: unknown): Board {
  const o = obj(v);
  const byId = new Map<string, Obj>();
  for (const c of arr<Obj>(o.columns)) if (c && typeof c === "object" && typeof c.id === "string") byId.set(c.id, c);
  const columns: BoardColumn[] = COLUMN_ORDER.map((id) => {
    const c = byId.get(id) ?? {};
    const cards = arr(c.cards).map(card).filter((k) => k.request_id);
    return {
      id, label: str(c.label), stage: isStage(c.stage) ? c.stage : null, cards,
      count: num(c.count, cards.length), value_usd: num(c.value_usd, cards.reduce((s, k) => s + k.value_usd, 0)),
    };
  });
  const t = obj(o.totals);
  return {
    columns,
    totals: { count: num(t.count, columns.reduce((s, c) => s + c.count, 0)), value_usd: num(t.value_usd, columns.reduce((s, c) => s + c.value_usd, 0)) },
  };
}

function inboxItem(v: unknown): InboxItem | null {
  const o = obj(v);
  const r = normalizeSummary(o.request);
  if (!r.request_id) return null;
  return { request: r, step: step(o.step), reason: str(o.reason) };
}

export function normalizeInbox(v: unknown): Inbox {
  const o = obj(v);
  const approvals = arr(o.approvals).map(inboxItem).filter((i): i is InboxItem => !!i);
  const info = arr(o.info_requests).map(inboxItem).filter((i): i is InboxItem => !!i);
  const mentions = arr<Notification>(o.mentions).filter((n) => !!n && typeof n === "object" && typeof n.notification_id === "number")
    .map((n) => ({ ...n, actor: personRef(n.actor), title: str(n.title), body: str(n.body) }));
  const c = obj(o.counts);
  return {
    approvals, info_requests: info, mentions,
    counts: {
      approvals: num(c.approvals, approvals.length), info_requests: num(c.info_requests, info.length),
      mentions: num(c.mentions, mentions.filter((m) => !m.read_at).length),
      breached: num(c.breached, approvals.filter((a) => (a.step?.sla_state ?? a.request.sla_state) === "breached").length),
    },
  };
}

/** The step that is active now (PENDING / INFO_REQUESTED), if any. */
export function activeStep(steps: ApprovalStep[]): ApprovalStep | null {
  return steps.find((s) => s.status === "PENDING" || s.status === "INFO_REQUESTED") ?? null;
}
