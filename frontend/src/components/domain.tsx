// Shared workflow visuals — every page renders people, stages, SLAs, money and lanes through these,
// so the board, the request drawer, the inbox and the waves read as one system.
import { ArrowRight, Clock, PauseCircle, TriangleAlert } from "lucide-react";
import type { ColumnId, PersonRef, Priority, SlaState, Stage } from "../lib/types";
import { until, usd } from "../lib/format";
import { StatusChip } from "./StatusChip";
import { Tooltip } from "./Tooltip";

export const STAGE_LABEL: Record<Stage, string> = { FINANCE: "Finance", TRADE: "Trade compliance", IBP: "IBP" };
export const STAGE_SHORT: Record<Stage, string> = { FINANCE: "Finance", TRADE: "Trade", IBP: "IBP" };
export const STAGES: Stage[] = ["FINANCE", "TRADE", "IBP"];

/** CSS colour of a stage / board column (token based, light + dark). */
export const STAGE_COLOR: Record<Stage, string> = {
  FINANCE: "hsl(var(--stage-finance))",
  TRADE: "hsl(var(--stage-trade))",
  IBP: "hsl(var(--stage-ibp))",
};
export const COLUMN_COLOR: Record<ColumnId, string> = {
  DRAFT: "hsl(var(--muted-foreground))",
  FINANCE: STAGE_COLOR.FINANCE,
  TRADE: STAGE_COLOR.TRADE,
  IBP: STAGE_COLOR.IBP,
  READY_FOR_SAP: "hsl(var(--primary))",
  EXECUTION: "hsl(var(--stage-sap))",
  DONE: "hsl(var(--success))",
  CLOSED: "hsl(var(--muted-foreground))",
};
export const COLUMN_LABEL: Record<ColumnId, string> = {
  DRAFT: "Draft", FINANCE: "Finance", TRADE: "Trade", IBP: "IBP", READY_FOR_SAP: "Ready for SAP",
  EXECUTION: "In SAP / transit", DONE: "Received", CLOSED: "Closed",
};

function initials(name: string | null | undefined, email: string): string {
  const src = (name && name.trim()) || email.split("@")[0].replace(/[._-]+/g, " ");
  return src.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]!.toUpperCase()).join("");
}

function hueOf(p: PersonRef): number {
  if (typeof p.avatar_hue === "number") return p.avatar_hue;
  let h = 0;
  for (const c of p.email) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/** Round initials avatar with the person's hue. */
export function Avatar({ person, size = 26, ring }: { person: PersonRef | null | undefined; size?: number; ring?: boolean }) {
  if (!person) return <span className="inline-block rounded-full bg-muted" style={{ width: size, height: size }} aria-hidden="true" />;
  const h = hueOf(person);
  return (
    <span title={`${person.display_name}${person.title ? ` — ${person.title}` : ""}`} data-testid="avatar"
      className={`inline-grid shrink-0 place-items-center rounded-full font-bold ${ring ? "ring-2 ring-background" : ""}`}
      style={{ width: size, height: size, fontSize: Math.max(9, size * 0.38), background: `hsl(${h} 70% 50% / 0.22)`, color: `hsl(${h} 75% var(--avatar-l, 68%))` }}>
      {initials(person.display_name, person.email)}
    </span>
  );
}

/** Avatar + name (+ optional title on a second line). */
export function PersonChip({ person, size = 24, showTitle = false, className = "" }: { person: PersonRef | null | undefined; size?: number; showTitle?: boolean; className?: string }) {
  if (!person) return <span className="text-muted-foreground">Unassigned</span>;
  return (
    <span className={`inline-flex min-w-0 items-center gap-2 ${className}`}>
      <Avatar person={person} size={size} />
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-ui-sm font-semibold">{person.display_name}</span>
        {showTitle && person.title && <span className="block truncate text-ui-2xs text-muted-foreground">{person.title}</span>}
      </span>
    </span>
  );
}

/** Coloured stage pill. */
export function StageBadge({ stage, short = true }: { stage: Stage | null | undefined; short?: boolean }) {
  if (!stage) return null;
  const c = STAGE_COLOR[stage];
  return (
    <span data-testid="stage-badge" data-stage={stage}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-ui-2xs font-bold uppercase tracking-wide"
      style={{ color: c, borderColor: `color-mix(in srgb, ${c} 45%, transparent)`, background: `color-mix(in srgb, ${c} 12%, transparent)` }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />
      {short ? STAGE_SHORT[stage] : STAGE_LABEL[stage]}
    </span>
  );
}

/** Request / step / wave status chip (tones from StatusChip). */
export function StatusBadge({ status }: { status: string | null | undefined }) {
  return <StatusChip status={status} />;
}

const PRIORITY_TONE: Record<Priority, string> = {
  LOW: "text-muted-foreground", MEDIUM: "text-info", HIGH: "text-warning", CRITICAL: "text-destructive",
};
/** Priority as a small coloured label with bars (like issue trackers). */
export function PriorityBadge({ priority }: { priority: Priority | null | undefined }) {
  if (!priority || !(priority in PRIORITY_TONE)) return null;
  const n = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 }[priority];
  return (
    <span className={`inline-flex items-center gap-1 text-ui-2xs font-bold uppercase ${PRIORITY_TONE[priority]}`} title={`Priority ${priority.toLowerCase()}`} data-testid="priority-badge">
      <span className="inline-flex items-end gap-[2px]" aria-hidden="true">
        {[1, 2, 3, 4].map((i) => <span key={i} className={`w-[3px] rounded-sm ${i <= n ? "bg-current" : "bg-current/20"}`} style={{ height: 3 + i * 2 }} />)}
      </span>
      {priority.toLowerCase()}
    </span>
  );
}

/** SLA state of the active step: ok / warning / breached / paused (info requested). */
export function SlaBadge({ state, dueAt, compact = false }: { state: SlaState | null | undefined; dueAt?: string | null; compact?: boolean }) {
  if (!state || state === "none" || !["ok", "warning", "breached", "paused"].includes(state)) return null;
  const map = {
    ok: { cls: "text-success border-success/35 bg-success/10", icon: <Clock size={11} />, label: dueAt ? until(dueAt) : "on track" },
    warning: { cls: "text-warning border-warning/40 bg-warning/10", icon: <Clock size={11} />, label: dueAt ? until(dueAt) : "SLA at risk" },
    breached: { cls: "text-destructive border-destructive/45 bg-destructive/10", icon: <TriangleAlert size={11} />, label: dueAt ? until(dueAt) : "SLA breached" },
    paused: { cls: "text-warning border-warning/40 bg-warning/10", icon: <PauseCircle size={11} />, label: "waiting for info" },
  }[state];
  return (
    <span data-testid="sla-badge" data-sla={state}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-px text-ui-2xs font-semibold ${map.cls}`}>
      {map.icon}{compact && state === "ok" ? null : map.label}
    </span>
  );
}

/** Money in USD with the exact value in a tooltip. */
export function Money({ value, className = "" }: { value: number | null | undefined; className?: string }) {
  return (
    <Tooltip width={160} content={<span className="font-mono">{usd(value, true)}</span>}>
      <span className={`num ${className}`} data-testid="money">{usd(value)}</span>
    </Tooltip>
  );
}

/** "US-MEM → NL-VNL" with region tags. */
export function Lane({ from, to, fromRegion, toRegion, compact = false }: { from: string; to: string; fromRegion?: string; toRegion?: string; compact?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-ui-xs" data-testid="lane">
      <span className="truncate">{from}</span>
      {!compact && fromRegion && <span className="rounded bg-muted px-1 text-ui-2xs text-muted-foreground">{fromRegion}</span>}
      <ArrowRight size={12} className="shrink-0 text-muted-foreground" />
      <span className="truncate">{to}</span>
      {!compact && toRegion && <span className="rounded bg-muted px-1 text-ui-2xs text-muted-foreground">{toRegion}</span>}
    </span>
  );
}

/** "SAP S/4HANA (simulated)" — shown next to every SAP artefact so nobody mistakes it for a live posting. */
export function SimulatedSapTag() {
  return (
    <span className="inline-flex items-center rounded border border-stage-sap/40 bg-stage-sap/10 px-1.5 py-px text-ui-2xs font-bold text-stage-sap" data-testid="sap-simulated">
      SAP S/4HANA · simulated
    </span>
  );
}
