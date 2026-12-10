// Coverage: for each stage, who gets a $100k probe request for every franchise × region — gaps, ambiguity and
// absent approvers stand out before a real request hits them. A cell opens the tester prefilled.
import { motion } from "framer-motion";
import { Avatar, StageBadge, STAGE_LABEL, STAGES } from "../../components/domain";
import { Card } from "../../components/Card";
import { EmptyState } from "../../components/EmptyState";
import { useAppState } from "../../context/AppState";
import type { CoverageCell, RoutingWarningCode, Stage } from "../../lib/types";
import { localPart, usePeopleIndex } from "./govern-ui";
import { FLAG_META } from "./routing-meta";

export type CoverageMap = Partial<Record<Stage, CoverageCell[]>>;
export interface Probe { stage: Stage; franchise: string; region: string }

type Tint = "gap" | "ambiguous" | "info" | "ok";
export function tintOf(warnings: RoutingWarningCode[]): Tint {
  if (warnings.includes("ROUTING_GAP")) return "gap";
  if (warnings.includes("AMBIGUOUS_RULES")) return "ambiguous";
  if (warnings.includes("OUT_OF_OFFICE") || warnings.includes("INACTIVE_APPROVER")) return "info";
  return "ok";
}
const TINT_CLS: Record<Tint, string> = {
  gap: "border-destructive/55 bg-destructive/12 hover:bg-destructive/18",
  ambiguous: "border-warning/55 bg-warning/12 hover:bg-warning/18",
  info: "border-info/45 bg-info/10 hover:bg-info/16",
  ok: "border-border/80 bg-background/40 hover:bg-accent/60",
};
const LEGEND: { tint: Tint; label: string }[] = [
  { tint: "gap", label: "Routing gap → CoE fallback queue" },
  { tint: "ambiguous", label: "Ambiguous rules (equal priority & specificity)" },
  { tint: "info", label: "Approver out of office or inactive → delegate / backup" },
  { tint: "ok", label: "Routed by rule" },
];

const AXIS: Record<Stage, string> = { FINANCE: "Source region (shipping P&L)", TRADE: "Destination region (importing)", IBP: "Destination region (receiving plan)" };

function order(values: string[], preferred: string[]): string[] {
  const set = [...new Set(values)];
  return [...preferred.filter((p) => set.includes(p)), ...set.filter((v) => !preferred.includes(v)).sort()];
}

function Matrix({ stage, cells, onProbe, delay }: { stage: Stage; cells: CoverageCell[]; onProbe: (p: Probe) => void; delay: number }) {
  const { reference } = useAppState();
  const people = usePeopleIndex();
  const franchises = order(cells.map((c) => c.franchise), ["*", ...(reference?.franchises ?? [])]);
  const regions = order(cells.map((c) => c.region), reference?.regions ?? []);
  const at = new Map(cells.map((c) => [`${c.franchise}|${c.region}`, c]));
  const count = (t: Tint) => cells.filter((c) => tintOf(c.warnings) === t).length;
  return (
    <Card delay={delay} testId={`coverage-${stage}`}
      title={<span className="inline-flex items-center gap-2"><StageBadge stage={stage} short={false} /> coverage</span>}
      subtitle={`${cells.length} combinations probed at $100k · ${AXIS[stage]} across, franchise down`}
      actions={
        <span className="inline-flex flex-wrap gap-1.5 text-ui-2xs font-semibold" data-testid={`coverage-counts-${stage}`}>
          <span className="rounded-full border border-destructive/40 bg-destructive/10 px-2 py-px text-destructive">{count("gap")} gaps</span>
          <span className="rounded-full border border-warning/40 bg-warning/10 px-2 py-px text-warning">{count("ambiguous")} ambiguous</span>
          <span className="rounded-full border border-info/40 bg-info/10 px-2 py-px text-info">{count("info")} away / inactive</span>
        </span>
      }>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] border-separate border-spacing-1.5 text-ui-xs" aria-label={`${STAGE_LABEL[stage]} coverage by franchise and region`}>
          <thead>
            <tr>
              <th scope="col" className="w-36 text-left text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Franchise</th>
              {regions.map((r) => <th key={r} scope="col" className="text-left text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">{r}</th>)}
            </tr>
          </thead>
          <tbody>
            {franchises.map((f) => (
              <tr key={f}>
                <th scope="row" className="pr-2 text-left text-ui-sm font-semibold">{f === "*" ? <span className="text-muted-foreground">Any franchise</span> : f}</th>
                {regions.map((r) => {
                  const c = at.get(`${f}|${r}`);
                  if (!c) return <td key={r} className="rounded-lg border border-dashed border-border/70 px-2 py-1.5 text-muted-foreground">—</td>;
                  const tint = tintOf(c.warnings);
                  const person = people.get(c.assignee_email);
                  const name = c.assignee_name || person?.display_name || localPart(c.assignee_email);
                  const why = c.warnings.map((w) => FLAG_META[w]?.label ?? w).join(", ");
                  return (
                    <td key={r} className="p-0">
                      <motion.button type="button" whileHover={{ y: -1 }} transition={{ type: "spring", stiffness: 520, damping: 30 }}
                        onClick={() => onProbe({ stage, franchise: f, region: r })} data-testid="coverage-cell" data-tint={tint} data-franchise={f} data-region={r}
                        aria-label={`${STAGE_LABEL[stage]} · ${f === "*" ? "any franchise" : f} · ${r}: ${name}${c.rule_id ? ` via ${c.rule_id}` : " via the CoE fallback queue"}${why ? ` (${why})` : ""}. Open in the tester.`}
                        className={`flex w-full min-w-0 items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors ${TINT_CLS[tint]}`}>
                        <Avatar person={{ email: c.assignee_email, display_name: name, avatar_hue: person?.avatar_hue }} size={22} />
                        <span className="min-w-0 leading-tight">
                          <span className="block truncate font-semibold">{name}</span>
                          <span className="block truncate font-mono text-ui-2xs text-muted-foreground">{c.rule_id ?? "fallback queue"}</span>
                        </span>
                        {c.warnings.length > 0 && (
                          <span className="ml-auto flex shrink-0 gap-0.5" aria-hidden="true">
                            {c.warnings.map((w) => <span key={w} className={tintOf([w]) === "gap" ? "text-destructive" : tintOf([w]) === "ambiguous" ? "text-warning" : "text-info"}>{FLAG_META[w]?.icon}</span>)}
                          </span>
                        )}
                      </motion.button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function CoverageTab({ coverage, onProbe }: { coverage: CoverageMap | undefined; onProbe: (p: Probe) => void }) {
  const stages = STAGES.filter((s) => (coverage?.[s]?.length ?? 0) > 0);
  return (
    <div className="space-y-4" data-testid="coverage-tab">
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-ui-xs text-muted-foreground" aria-label="Legend" data-testid="coverage-legend">
        {LEGEND.map((l) => (
          <li key={l.tint} className="inline-flex items-center gap-1.5">
            <span className={`h-3 w-5 rounded border ${TINT_CLS[l.tint]}`} aria-hidden="true" />{l.label}
          </li>
        ))}
        <li className="text-ui-2xs">Click a cell to see the full decision in “Who approves this?”.</li>
      </ul>
      {stages.length === 0
        ? <EmptyState title="No coverage computed" message="The rules endpoint returned no coverage matrix. The Rules tab and the tester still work." />
        : stages.map((s, i) => <Matrix key={s} stage={s} cells={coverage![s]!} onProbe={onProbe} delay={i} />)}
    </div>
  );
}
