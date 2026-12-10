// Workflow-specific badges built on the shared domain visuals (assigned-via, routing warnings, waves, comment kinds).
import { CalendarRange, TriangleAlert } from "lucide-react";
import { PriorityBadge, SlaBadge, STAGE_COLOR, STAGES } from "../../components/domain";
import { StatusChip } from "../../components/StatusChip";
import { Tooltip } from "../../components/Tooltip";
import { date } from "../../lib/format";
import type { AssignedVia, CommentKind, Stage, WaveSummary } from "../../lib/types";
import { ASSIGNED_VIA, describeWarning, KIND_TONE } from "./labels";
import { isPriority, isSla } from "./normalize";

/** How the approver was chosen (rule / OOO delegate / backup / fallback / reroute / override), with the why in a tooltip. */
export function AssignedViaBadge({ via, ruleId }: { via: AssignedVia | string | null | undefined; ruleId?: string | null }) {
  if (!via) return null;
  const m = (ASSIGNED_VIA as Record<string, (typeof ASSIGNED_VIA)[AssignedVia]>)[via];
  if (!m) return <StatusChip status={via} />;
  return (
    <Tooltip width={280} content={<span className="block leading-relaxed">{m.explain}{ruleId ? <span className="mt-1 block font-mono text-muted-foreground">{ruleId}</span> : null}</span>}>
      <span tabIndex={0} data-testid="assigned-via" data-via={via}><StatusChip status={via} tone={m.tone} label={m.label} /></span>
    </Tooltip>
  );
}

/** Amber lines naming each routing correction or problem. */
export function RoutingWarnings({ warnings, compact = false }: { warnings: string[]; compact?: boolean }) {
  if (!warnings.length) return null;
  return (
    <ul className="space-y-1" data-testid="routing-warnings">
      {warnings.map((w, i) => {
        const d = describeWarning(w);
        return (
          <li key={`${w}-${i}`} className="flex items-start gap-1.5 text-ui-xs text-warning">
            <TriangleAlert size={12} className="mt-0.5 shrink-0" />
            <span><span className="font-semibold">{d.label}</span>{!compact && d.explain !== d.label && <span className="text-muted-foreground"> — {d.explain}</span>}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Warning icon with the routing story in a tooltip (board cards, inbox rows). */
export function RoutingWarningIcon({ warnings }: { warnings: string[] }) {
  if (!warnings.length) return null;
  const items = warnings.map(describeWarning);
  return (
    <Tooltip width={260} content={<span className="block space-y-1">{items.map((d, i) => <span key={i} className="block"><span className="font-semibold">{d.label}</span></span>)}</span>}>
      <span tabIndex={0} role="img" aria-label={`Routing note: ${items.map((d) => d.label).join("; ")}`} data-testid="routing-warning-icon"
        className="inline-grid h-5 w-5 place-items-center rounded-md bg-warning/12 text-warning">
        <TriangleAlert size={12} />
      </span>
    </Tooltip>
  );
}

/** Transfer wave ("sprint") chip. */
export function WaveChip({ waveId, waves, size = "sm" }: { waveId: string | null | undefined; waves?: WaveSummary[] | null; size?: "sm" | "md" }) {
  if (!waveId) return null;
  const w = waves?.find((x) => x.wave_id === waveId);
  const label = w?.name ?? waveId;
  const active = w?.status === "ACTIVE";
  return (
    <span title={w ? `${w.name} · ${w.status.toLowerCase()} · ${date(w.start_date)} – ${date(w.end_date)}` : waveId} data-testid="wave-chip"
      className={`inline-flex max-w-[11rem] items-center gap-1 truncate rounded-md border px-1.5 py-px font-semibold ${size === "sm" ? "text-ui-2xs" : "text-ui-xs"} ${active ? "border-primary/40 bg-primary/10 text-primary" : "border-border bg-muted/60 text-muted-foreground"}`}>
      <CalendarRange size={size === "sm" ? 10 : 12} className="shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  );
}

export function KindBadge({ kind }: { kind: CommentKind | string }) {
  if (!kind || kind === "COMMENT") return null;
  const tone = (KIND_TONE as Record<string, (typeof KIND_TONE)[CommentKind]>)[kind] ?? "neutral";
  return <span data-testid="kind-badge" data-kind={kind}><StatusChip status={kind} tone={tone} /></span>;
}

/** SlaBadge that ignores unknown states instead of crashing. */
export function SafeSla({ state, dueAt, compact }: { state: unknown; dueAt?: string | null; compact?: boolean }) {
  if (!isSla(state) || state === "none") return null;
  return <SlaBadge state={state} dueAt={dueAt} compact={compact} />;
}

export function SafePriority({ priority }: { priority: unknown }) {
  return isPriority(priority) ? <PriorityBadge priority={priority} /> : null;
}

/** Three-segment Finance → Trade → IBP progress (stage colours); the current stage pulses softly. */
export function StageProgress({ done, current, failed = false }: { done: number; current: Stage | null; failed?: boolean }) {
  return (
    <div className="flex gap-1" aria-label={`${Math.min(done, 3)} of 3 approvals done`} role="img" data-testid="stage-progress">
      {STAGES.map((s, i) => {
        const c = STAGE_COLOR[s];
        const isDone = i < done;
        const isCurrent = current === s && !isDone;
        return (
          <span key={s} className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-muted" data-state={isDone ? "done" : isCurrent ? "current" : "todo"}>
            {isDone && <span className="absolute inset-0 rounded-full" style={{ background: c }} />}
            {isCurrent && <span className="absolute inset-y-0 left-0 w-1/2 rounded-full" style={{ background: failed ? "hsl(var(--destructive))" : c, opacity: 0.85 }} />}
          </span>
        );
      })}
    </div>
  );
}
