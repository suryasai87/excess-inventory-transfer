// Detail panels of a transfer wave: burndown, velocity, the wave's mini board (drop zone) and the backlog.
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { CalendarPlus, GripVertical, Inbox, Minus, Plus, Search, TriangleAlert } from "lucide-react";
import { DragEvent, ReactNode, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS, GRID, TOOLTIP } from "../../components/chartTheme";
import { Avatar, COLUMN_COLOR, COLUMN_LABEL, Money, PriorityBadge, SlaBadge, StageBadge } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { StatusChip } from "../../components/StatusChip";
import { TrendChart } from "../../components/TrendChart";
import { Button, Segmented } from "../../components/ui";
import { num, usd } from "../../lib/format";
import type { ColumnId, Priority, RequestSummary, SlaState, WaveDetail, WaveSummary } from "../../lib/types";
import { isNum, overCapacityIfAdded, overCapacityNow, todayIso } from "./planning";

export const COLUMNS: ColumnId[] = ["DRAFT", "FINANCE", "TRADE", "IBP", "READY_FOR_SAP", "EXECUTION", "DONE", "CLOSED"];
const PRIORITIES: Priority[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];
const SLA_STATES: SlaState[] = ["ok", "warning", "breached", "paused"];
const PRIORITY_RANK: Record<Priority, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

/** Board column of a request (server-computed; derived from status when a payload omits it). */
export function columnOf(r: RequestSummary): ColumnId {
  if (r.column && COLUMNS.includes(r.column)) return r.column;
  switch (r.status) {
    case "IN_REVIEW": return r.current_stage ?? "FINANCE";
    case "READY_FOR_SAP": return "READY_FOR_SAP";
    case "SAP_POSTED": case "IN_TRANSIT": return "EXECUTION";
    case "RECEIVED": return "DONE";
    case "REJECTED": case "CANCELLED": return "CLOSED";
    default: return "DRAFT";
  }
}

// ------------------------------------------------------------------ burndown
type Mode = "requests" | "value";

export function BurndownPanel({ burndown }: { burndown: WaveDetail["burndown"] }) {
  const [mode, setMode] = useState<Mode>("requests");
  const rows = useMemo(() => {
    const clean = (Array.isArray(burndown) ? burndown : []).filter((b) => b && b.date);
    const firstIdeal = clean.find((b) => isNum(b.ideal_requests))?.ideal_requests ?? 0;
    const firstValue = clean.find((b) => isNum(b.remaining_value_usd))?.remaining_value_usd ?? 0;
    // the API gives the ideal line in requests; the value view scales it pro rata to the opening value
    return clean.map((b) => ({
      ...b,
      ideal_value_usd: firstIdeal > 0 && isNum(b.ideal_requests) ? (b.ideal_requests / firstIdeal) * firstValue : null,
    }));
  }, [burndown]);
  if (rows.length < 2) return <EmptyState compact title="No burndown yet" message="The burndown starts once the wave has begun." />;
  const today = todayIso();
  const markers = rows.some((r) => r.date === today) ? [{ x: today, label: "today" }] : [];
  return (
    <div data-testid="burndown">
      <div className="mb-2 flex justify-end">
        <Segmented label="Burndown unit" size="sm" value={mode} onChange={setMode}
          options={[{ value: "requests", label: "Requests" }, { value: "value", label: "Value" }]} />
      </div>
      {mode === "requests" ? (
        <TrendChart data={rows} x="date" height={240} legend markers={markers} yDomain={[0, "auto"]} yFormat={(v) => num(v)}
          series={[
            { key: "remaining_requests", label: "Remaining", kind: "area", color: "hsl(var(--primary))" },
            { key: "ideal_requests", label: "Ideal", dashed: true, color: "hsl(var(--muted-foreground))" },
          ]} />
      ) : (
        <TrendChart data={rows} x="date" height={240} legend markers={markers} yDomain={[0, "auto"]} yFormat={(v) => usd(v)}
          series={[
            { key: "remaining_value_usd", label: "Remaining value", kind: "area", color: "hsl(var(--info))" },
            { key: "ideal_value_usd", label: "Ideal (pro rata)", dashed: true, color: "hsl(var(--muted-foreground))" },
          ]} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ velocity
export function VelocityPanel({ velocity, selectedId, closedIds }: { velocity: WaveDetail["velocity"]; selectedId: string; closedIds: Set<string> }) {
  const reduce = useReducedMotion();
  const rows = (Array.isArray(velocity) ? velocity : []).filter((v) => v && v.wave_id).map((v) => ({
    ...v, completed_requests: isNum(v.completed_requests) ? v.completed_requests : 0,
  }));
  if (!rows.length) return <EmptyState compact title="No velocity yet" message="Velocity appears once a wave completes transfers." />;
  const closed = rows.filter((r) => closedIds.has(r.wave_id));
  const avg = closed.length ? closed.reduce((a, r) => a + r.completed_requests, 0) / closed.length : null;
  type Row = (typeof rows)[number];
  const Tip = ({ active, payload }: { active?: boolean; payload?: ReadonlyArray<{ payload?: unknown }> }) => {
    const r = active && payload?.length ? (payload[0]?.payload as Row | undefined) : undefined;
    if (!r) return null;
    return (
      <div style={TOOLTIP.contentStyle} className="px-3 py-2 text-ui-xs">
        <div className="mb-1 font-semibold">{r.name}</div>
        <div className="flex justify-between gap-4"><span className="text-muted-foreground">Received</span><span className="font-mono">{num(r.completed_requests)}</span></div>
        <div className="flex justify-between gap-4"><span className="text-muted-foreground">Value</span><span className="font-mono">{usd(r.completed_value_usd)}</span></div>
      </div>
    );
  };
  return (
    <div style={{ width: "100%", height: 270 }} data-testid="velocity">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 18, right: 8, bottom: 4, left: 0 }}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="name" {...AXIS} interval={0} tick={{ ...AXIS.tick, fontSize: 10 }} />
          <YAxis {...AXIS} width={30} allowDecimals={false} />
          <Tooltip cursor={{ fill: "hsl(var(--muted-foreground) / 0.08)" }} content={Tip} />
          {avg !== null && (
            <ReferenceLine y={avg} stroke="hsl(var(--success))" strokeDasharray="6 4" ifOverflow="extendDomain"
              label={{ value: `avg ${num(avg, 1)}`, position: "insideTopRight", fill: "hsl(var(--success))", fontSize: 10 }} />
          )}
          <Bar dataKey="completed_requests" name="Received" radius={[6, 6, 0, 0]} maxBarSize={48} isAnimationActive={!reduce}>
            {rows.map((r) => <Cell key={r.wave_id} fill={r.wave_id === selectedId ? "hsl(var(--primary))" : "hsl(var(--muted-foreground))"} fillOpacity={r.wave_id === selectedId ? 0.9 : 0.4} />)}
            <LabelList dataKey="completed_requests" position="top" style={{ fill: "hsl(var(--foreground))", fontSize: 11, fontFamily: "DM Mono, ui-monospace, monospace" }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ------------------------------------------------------------------ cards
function RequestMini({ r, footer, draggable, onDragStart, onDragEnd, dragging }: {
  r: RequestSummary;
  footer?: ReactNode;
  draggable?: boolean;
  onDragStart?: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd?: () => void;
  dragging?: boolean;
}) {
  return (
    <motion.div layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: dragging ? 0.45 : 1, y: 0 }} exit={{ opacity: 0, scale: 0.96 }}
      transition={{ duration: 0.35, ease: "easeOut" }}
      className={`rounded-lg border border-border/70 bg-card/70 p-2.5 ${draggable ? "cursor-grab active:cursor-grabbing" : ""}`}>
      <div draggable={draggable} onDragStart={onDragStart} onDragEnd={onDragEnd} data-testid="request-mini" data-request={r.request_id}>
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1">
            {draggable && <GripVertical size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />}
            <Link to={`/requests/${encodeURIComponent(r.request_id)}`} className="truncate font-mono text-ui-2xs font-semibold text-primary hover:underline" draggable={false}>{r.request_id}</Link>
          </span>
          {r.priority && PRIORITIES.includes(r.priority) && <PriorityBadge priority={r.priority} />}
        </div>
        <div className="mt-1 line-clamp-2 text-ui-xs font-semibold leading-snug" title={r.title || r.product_name}>{r.title || r.product_name}</div>
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <Money value={r.value_usd} className="text-ui-2xs" />
          <span className="flex items-center gap-1">
            {r.sla_state && SLA_STATES.includes(r.sla_state) && <SlaBadge state={r.sla_state} dueAt={r.sla_due_at} compact />}
            {r.current_assignee && <Avatar person={r.current_assignee} size={20} />}
          </span>
        </div>
      </div>
      {footer && <div className="mt-2 border-t border-border/50 pt-2">{footer}</div>}
    </motion.div>
  );
}

// ------------------------------------------------------------------ wave mini board (drop target)
export function WaveBoard({ wave, requests, dragged, canDrop, onDropRequest, canRemove, onRemove, busy }: {
  wave: WaveSummary;
  requests: RequestSummary[];
  /** the backlog request being dragged, if any */
  dragged: RequestSummary | null;
  canDrop: boolean;
  onDropRequest: (requestId: string) => void;
  canRemove: (r: RequestSummary) => boolean;
  onRemove: (r: RequestSummary) => void;
  busy: Set<string>;
}) {
  const [over, setOver] = useState(false);
  const groups = COLUMNS.map((c) => ({ id: c, cards: requests.filter((r) => columnOf(r) === c) })).filter((g) => g.cards.length);
  const projected = dragged ? overCapacityIfAdded(wave, dragged) : null;
  const nowOver = overCapacityNow(wave);

  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (!canDrop) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    if (!over) setOver(true);
  };
  const onDragLeave = (e: DragEvent<HTMLElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    setOver(false);
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setOver(false);
    if (!canDrop) return;
    const id = e.dataTransfer?.getData("text/plain") || dragged?.request_id || "";
    if (id) onDropRequest(id);
  };

  const ring = over ? (projected ? "ring-2 ring-warning/80 bg-warning/5" : "ring-2 ring-primary/80 bg-primary/5") : dragged && canDrop ? "ring-1 ring-primary/40" : "";
  return (
    <section aria-label={`Requests in ${wave.name}`} data-testid="wave-dropzone" data-over={over ? "true" : "false"}
      onDragOver={onDragOver} onDragEnter={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}
      className={`rounded-xl transition ${ring}`}>
      <AnimatePresence>
        {(dragged && canDrop) && (
          <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
            className={`mb-2 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-ui-xs font-semibold ${projected ? "border-warning/45 bg-warning/10 text-warning" : "border-primary/40 bg-primary/10 text-primary"}`}
            data-testid="drop-hint">
            {projected ? <TriangleAlert size={13} /> : <CalendarPlus size={13} />}
            {projected ? `Drop to add ${dragged.request_id} — ${projected}` : `Drop to add ${dragged.request_id} to ${wave.name}`}
          </motion.div>
        )}
      </AnimatePresence>
      {nowOver && (
        <div role="status" data-testid="over-capacity" className="mb-2 flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-ui-xs font-semibold text-destructive">
          <TriangleAlert size={13} /> {wave.name} is over capacity ({nowOver}) — move something to the next wave.
        </div>
      )}
      {!groups.length ? (
        <EmptyState compact icon={<Inbox size={18} />} title="Nothing planned in this wave yet"
          message={canDrop ? "Drag requests here from the backlog, or use “Add to wave”." : undefined} />
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-1" data-testid="wave-board">
          {groups.map((g) => (
            <div key={g.id} className="w-[184px] shrink-0" data-testid="wave-column" data-column={g.id}>
              <div className="mb-1.5 flex items-center justify-between gap-2 border-b-2 pb-1" style={{ borderColor: COLUMN_COLOR[g.id] }}>
                <span className="text-ui-2xs font-bold uppercase tracking-wide" style={{ color: COLUMN_COLOR[g.id] }}>{COLUMN_LABEL[g.id]}</span>
                <span className="num text-ui-2xs text-muted-foreground">{g.cards.length}</span>
              </div>
              <div className="space-y-2">
                <AnimatePresence initial={false}>
                  {g.cards.map((r) => (
                    <RequestMini key={r.request_id} r={r} footer={canRemove(r) ? (
                      <Button size="sm" variant="ghost" className="w-full !justify-start text-muted-foreground" icon={<Minus size={12} />}
                        disabled={busy.has(r.request_id)} onClick={() => onRemove(r)} data-testid="remove-from-wave">
                        {busy.has(r.request_id) ? "Removing…" : "Remove from wave"}
                      </Button>
                    ) : undefined} />
                  ))}
                </AnimatePresence>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ backlog
export function BacklogPanel({ wave, backlog, canAdd, addBlockedReason, onAdd, busy, onDragStart, onDragEnd, draggingId }: {
  wave: WaveSummary;
  backlog: RequestSummary[];
  canAdd: (r: RequestSummary) => boolean;
  /** why adding is not possible at all (closed wave, read-only), shown once */
  addBlockedReason: string | null;
  onAdd: (r: RequestSummary) => void;
  busy: Set<string>;
  onDragStart: (r: RequestSummary) => void;
  onDragEnd: () => void;
  draggingId: string | null;
}) {
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return backlog
      .filter((r) => !needle || [r.request_id, r.title, r.product_name, r.sku, r.franchise, r.source_location, r.dest_location].some((v) => (v ?? "").toLowerCase().includes(needle)))
      .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || (b.value_usd ?? 0) - (a.value_usd ?? 0));
  }, [backlog, q]);

  return (
    <div data-testid="backlog">
      <div className="mb-2 flex items-center gap-2">
        <span className="relative flex-1">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input type="search" name="backlog-q" aria-label="Filter the backlog" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter backlog…"
            className="h-8 w-full rounded-lg border border-border bg-card/70 pl-8 pr-2 text-ui-xs outline-none hover:border-foreground/30 focus:border-ring" />
        </span>
        <span className="num shrink-0 text-ui-2xs text-muted-foreground">{num(rows.length)} / {num(backlog.length)}</span>
      </div>
      {addBlockedReason && <p className="mb-2 rounded-lg border border-border bg-muted/50 px-3 py-1.5 text-ui-xs text-muted-foreground" data-testid="add-blocked">{addBlockedReason}</p>}
      {!backlog.length ? (
        <EmptyState compact title="The backlog is empty" message="Every open request is planned into a wave." />
      ) : !rows.length ? (
        <EmptyState compact title="No backlog request matches" />
      ) : (
        <div className="max-h-[560px] space-y-2 overflow-y-auto pr-1">
          <AnimatePresence initial={false}>
            {rows.map((r) => {
              const allowed = canAdd(r);
              const warn = allowed ? overCapacityIfAdded(wave, r) : null;
              return (
                <RequestMini key={r.request_id} r={r} draggable={allowed && !busy.has(r.request_id)} dragging={draggingId === r.request_id}
                  onDragStart={(e) => {
                    if (e.dataTransfer) {
                      e.dataTransfer.setData("text/plain", r.request_id);
                      e.dataTransfer.effectAllowed = "move";
                    }
                    onDragStart(r);
                  }}
                  onDragEnd={onDragEnd}
                  footer={
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1">
                        {r.status === "IN_REVIEW" ? <StageBadge stage={r.current_stage} /> : <StatusChip status={r.status} />}
                      </span>
                      {allowed ? (
                        <Button size="sm" variant={warn ? "secondary" : "primary"} icon={warn ? <TriangleAlert size={12} className="text-warning" /> : <Plus size={12} />}
                          disabled={busy.has(r.request_id)} onClick={() => onAdd(r)} title={warn ?? `Plan ${r.request_id} into ${wave.name}`} data-testid="add-to-wave">
                          {busy.has(r.request_id) ? "Adding…" : "Add to wave"}
                        </Button>
                      ) : !addBlockedReason ? (
                        <span className="text-ui-2xs text-muted-foreground" title="Only the requester or a Demand CoE coordinator can plan this transfer">requester / CoE only</span>
                      ) : null}
                    </div>
                  } />
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}
