// Wording and visuals for the routing engine's flags, warnings and assignment paths (CONTRACT §5).
import { CircleSlash, PlaneTakeoff, Split, UserX } from "lucide-react";
import type { ReactNode } from "react";
import { StatusChip, type Tone } from "../../components/StatusChip";
import { Tooltip } from "../../components/Tooltip";
import { usd } from "../../lib/format";
import type { AssignedVia, Reference, RoutingRule, RoutingWarningCode, Stage } from "../../lib/types";

export const FLAG_META: Record<RoutingWarningCode, { label: string; tone: Tone; icon: ReactNode; explain: string }> = {
  ROUTING_GAP: { label: "Routing gap", tone: "danger", icon: <CircleSlash size={11} aria-hidden="true" />,
    explain: "No active rule covers this combination, so requests land in the Demand CoE fallback queue until a rule is added." },
  AMBIGUOUS_RULES: { label: "Ambiguous", tone: "warning", icon: <Split size={11} aria-hidden="true" />,
    explain: "Two rules match the same requests with equal priority and specificity but different approvers. The first by rule id wins; deactivate or re-prioritise one." },
  INACTIVE_APPROVER: { label: "Inactive approver", tone: "info", icon: <UserX size={11} aria-hidden="true" />,
    explain: "The approver left the role. The engine assigns the rule's backup (or the CoE queue) and the Insights tab proposes updating the rule." },
  OUT_OF_OFFICE: { label: "Out of office", tone: "info", icon: <PlaneTakeoff size={11} aria-hidden="true" />,
    explain: "The approver is away today, so the engine assigns their delegate (else the rule backup, else the CoE queue)." },
};

/** Flag badge with its explanation in a tooltip. */
export function FlagBadge({ code, compact = false }: { code: RoutingWarningCode | string; compact?: boolean }) {
  const m = FLAG_META[code as RoutingWarningCode];
  if (!m) return <StatusChip status={code} />;
  return (
    <Tooltip width={280} content={<span className="block leading-relaxed"><b className="block">{m.label}</b>{m.explain}</span>}>
      <span tabIndex={0} data-testid="flag-badge" data-flag={code} aria-label={`${m.label}: ${m.explain}`}
        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-px text-ui-2xs font-bold uppercase tracking-wide ${TONE_CLS[m.tone]}`}>
        {m.icon}{compact ? null : m.label}
      </span>
    </Tooltip>
  );
}

const TONE_CLS: Record<Tone, string> = {
  success: "bg-success/12 text-success border-success/35",
  warning: "bg-warning/12 text-warning border-warning/40",
  danger: "bg-destructive/12 text-destructive border-destructive/40",
  info: "bg-info/12 text-info border-info/35",
  neutral: "bg-muted text-muted-foreground border-border",
  violet: "bg-violet/15 text-violet border-violet/40",
  primary: "bg-primary/12 text-primary border-primary/40",
};

export const VIA_META: Record<AssignedVia, { label: string; tone: Tone; explain: string }> = {
  rule: { label: "By rule", tone: "success", explain: "The winning rule's approver is active and in the office." },
  delegate_ooo: { label: "Delegate · out of office", tone: "info", explain: "The chosen approver is out of office today, so their delegate is assigned." },
  backup_inactive: { label: "Backup · approver inactive", tone: "info", explain: "The rule's approver is inactive, so the rule's backup is assigned." },
  fallback_queue: { label: "CoE fallback queue", tone: "danger", explain: "No usable rule or person, so the Demand CoE queue owner gets it and fixes the routing." },
  reroute: { label: "Rerouted", tone: "warning", explain: "Moved to another approver by hand." },
  override: { label: "Override", tone: "violet", explain: "A coordinator acted on someone's behalf." },
};

export function ViaChip({ via }: { via: AssignedVia }) {
  const m = VIA_META[via] ?? { label: via, tone: "neutral" as Tone, explain: "" };
  return <span title={m.explain}><StatusChip status={via} tone={m.tone} label={m.label} /></span>;
}

export const anyLabel = (v: string, what: string) => (v === "*" || !v ? `any ${what}` : v);

/** "any value", "≥ $400.0k", "< $100.0k", "$100.0k – $400.0k". */
export function valueBand(min: number | null | undefined, max: number | null | undefined): string {
  const lo = typeof min === "number" && min > 0 ? min : 0;
  const hi = typeof max === "number" ? max : null;
  if (!lo && hi === null) return "any value";
  if (hi === null) return `≥ ${usd(lo)}`;
  if (!lo) return `< ${usd(hi)}`;
  return `${usd(lo)} – ${usd(hi)}`;
}

/** Specificity the engine ranks by: non-* dimensions + 1 for a bounded value band. */
export function specificity(r: Pick<RoutingRule, "franchise" | "source_region" | "dest_region" | "min_value_usd" | "max_value_usd">): number {
  const dims = [r.franchise, r.source_region, r.dest_region].filter((v) => v && v !== "*").length;
  return dims + ((r.max_value_usd ?? null) !== null || (r.min_value_usd ?? 0) > 0 ? 1 : 0);
}

/** Franchises and regions: the reference lists, else whatever the rules mention. */
export function optionLists(reference: Reference | null, rules: RoutingRule[]): { franchises: string[]; regions: string[] } {
  const uniq = (xs: string[]) => [...new Set(xs.filter((x) => x && x !== "*"))];
  const franchises = reference?.franchises?.length ? reference.franchises : uniq(rules.map((r) => r.franchise)).sort();
  const regions = reference?.regions?.length ? reference.regions : uniq(rules.flatMap((r) => [r.source_region, r.dest_region])).sort();
  return { franchises, regions };
}

/** People functions that may approve a stage (the stage's own function). */
export const STAGE_FUNCTION: Record<Stage, Stage> = { FINANCE: "FINANCE", TRADE: "TRADE", IBP: "IBP" };

export const SEVERITY_TONE: Record<"high" | "medium" | "low", Tone> = { high: "danger", medium: "warning", low: "info" };
export const SEVERITY_RANK: Record<"high" | "medium" | "low", number> = { high: 0, medium: 1, low: 2 };
