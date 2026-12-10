import { motion } from "framer-motion";
import { ArrowRight, CircleDollarSign, Clock, Route, TrendingUp } from "lucide-react";
import { useMemo, useState } from "react";
import { Money } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { KpiTile } from "../../components/KpiTile";
import { SkeletonCard } from "../../components/Skeleton";
import { Segmented } from "../../components/ui";
import type { ApiState } from "../../hooks/useApi";
import { num, usd } from "../../lib/format";
import type { Lane } from "../../lib/types";
import { isNum } from "./bits";

type Metric = "net_benefit_usd" | "value_usd" | "opportunities";
const METRIC_LABEL: Record<Metric, string> = { net_benefit_usd: "Net benefit", value_usd: "Value", opportunities: "Moves" };
const fmt = (m: Metric, v: number) => (m === "opportunities" ? num(v) : usd(v));
const moves = (n: number | null | undefined) => `${num(n)} move${n === 1 ? "" : "s"}`;

/** Region order: the reference list first, then anything else the lanes mention. */
export function regionOrder(lanes: Lane[], reference: string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of reference ?? []) if (r && !seen.has(r)) { seen.add(r); out.push(r); }
  for (const l of lanes) for (const r of [l.source_region, l.dest_region]) if (r && !seen.has(r)) { seen.add(r); out.push(r); }
  return out;
}

export function LanesTab({ state, regions, onOpenLane }: {
  state: ApiState<Lane[]>;
  regions: string[] | null | undefined;
  /** jump to the recommended moves of a lane */
  onOpenLane: (source: string, dest: string) => void;
}) {
  const [metric, setMetric] = useState<Metric>("net_benefit_usd");
  const lanes = useMemo(() => (Array.isArray(state.data) ? state.data.filter((l) => l && l.source_region && l.dest_region) : []), [state.data]);
  const order = useMemo(() => regionOrder(lanes, regions), [lanes, regions]);
  const cell = (s: string, d: string) => lanes.find((l) => l.source_region === s && l.dest_region === d) ?? null;
  const max = Math.max(1, ...lanes.map((l) => (isNum(l[metric]) ? (l[metric] as number) : 0)));
  const ranked = [...lanes].sort((a, b) => (b.net_benefit_usd ?? 0) - (a.net_benefit_usd ?? 0));
  const totalValue = lanes.reduce((a, l) => a + (isNum(l.value_usd) ? l.value_usd : 0), 0);
  const totalNet = lanes.reduce((a, l) => a + (isNum(l.net_benefit_usd) ? l.net_benefit_usd : 0), 0);
  const moveCount = lanes.reduce((a, l) => a + (isNum(l.opportunities) ? l.opportunities : 0), 0);
  const leadW = lanes.reduce((a, l) => a + (isNum(l.lead_time_days) && isNum(l.opportunities) ? l.lead_time_days * l.opportunities : 0), 0);
  const loading = state.loading && !state.data;

  return (
    <div className="space-y-4" data-testid="lanes-tab">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile testId="lanes-count" label="Active lanes" value={lanes.length} loading={loading} icon={<Route size={14} />}
          definition="Region-to-region lanes with at least one recommended move." hint={moveCount ? moves(moveCount) : undefined} />
        <KpiTile testId="lanes-value" label="Value across lanes" value={totalValue} format="usd" loading={loading} icon={<CircleDollarSign size={14} />}
          definition="Recommended-move inventory value summed over every lane." />
        <KpiTile testId="lanes-net" label="Net benefit across lanes" value={totalNet} format="usd" loading={loading} icon={<TrendingUp size={14} />} tone="success"
          definition="Write-off avoided minus freight and duty, summed over every lane." />
        <KpiTile testId="lanes-lead" label="Avg lead time" value={moveCount ? leadW / moveCount : null} format="days" loading={loading} icon={<Clock size={14} />}
          definition="Lane lead time weighted by the number of recommended moves." />
      </div>

      {state.error && !state.data ? (
        <ErrorState compact error={state.error} title="Lanes could not load" onRetry={state.reload} />
      ) : loading ? (
        <SkeletonCard lines={6} />
      ) : !lanes.length ? (
        <EmptyState title="No lanes with recommended moves" />
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <section className="glass rounded-xl p-4" aria-label="Lane heat grid">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-ui-md font-bold">Source × destination</h3>
                <p className="text-ui-xs text-muted-foreground">Darker = more {METRIC_LABEL[metric].toLowerCase()}. Pick a cell to see its moves.</p>
              </div>
              <Segmented label="Heat metric" size="sm" value={metric} onChange={setMetric}
                options={(Object.keys(METRIC_LABEL) as Metric[]).map((m) => ({ value: m, label: METRIC_LABEL[m] }))} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-separate border-spacing-1.5" data-testid="lane-grid">
                <caption className="sr-only">Lanes by source region (rows) and destination region (columns)</caption>
                <thead>
                  <tr>
                    <th scope="col" className="text-left text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">From ↓ · To →</th>
                    {order.map((d) => <th key={d} scope="col" className="text-center text-ui-xs font-bold">{d}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {order.map((s, si) => (
                    <tr key={s}>
                      <th scope="row" className="pr-1 text-left text-ui-xs font-bold">{s}</th>
                      {order.map((d, di) => {
                        if (s === d) return <td key={d} className="h-[72px] rounded-lg bg-muted/40 text-center text-ui-2xs text-muted-foreground" aria-label={`${s} to ${d}: same region`}>—</td>;
                        const l = cell(s, d);
                        if (!l) return <td key={d} className="h-[72px] rounded-lg border border-dashed border-border/70 text-center text-ui-2xs text-muted-foreground">no moves</td>;
                        const v = isNum(l[metric]) ? (l[metric] as number) : 0;
                        const ratio = v / max;
                        return (
                          <td key={d} className="h-[72px] p-0">
                            <motion.button type="button" onClick={() => onOpenLane(s, d)} data-testid="lane-cell" data-lane={`${s}-${d}`}
                              initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.4, ease: "easeOut", delay: 0.03 * (si * order.length + di) }}
                              whileHover={{ y: -2 }} aria-label={`${s} to ${d}: ${num(l.opportunities)} moves, ${usd(l.net_benefit_usd)} net benefit — show moves`}
                              className="flex h-full w-full flex-col items-center justify-center rounded-lg border px-1 text-center"
                              style={{
                                background: `color-mix(in srgb, hsl(var(--primary)) ${Math.round(8 + ratio * 52)}%, transparent)`,
                                borderColor: `color-mix(in srgb, hsl(var(--primary)) ${Math.round(20 + ratio * 50)}%, transparent)`,
                              }}>
                              <span className="num text-ui-sm font-bold">{fmt(metric, v)}</span>
                              <span className="text-ui-2xs text-muted-foreground">{moves(l.opportunities)} · {isNum(l.lead_time_days) ? `${l.lead_time_days} d` : "—"}</span>
                            </motion.button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="glass rounded-xl p-4" aria-label="Lanes ranked by net benefit">
            <h3 className="text-ui-md font-bold">Ranked by net benefit</h3>
            <ul className="mt-3 space-y-2" data-testid="lane-list">
              {ranked.map((l, i) => {
                const share = totalNet > 0 && isNum(l.net_benefit_usd) ? l.net_benefit_usd / totalNet : 0;
                return (
                  <motion.li key={`${l.source_region}-${l.dest_region}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, ease: "easeOut", delay: 0.04 * i }}>
                    <button type="button" onClick={() => onOpenLane(l.source_region, l.dest_region)} data-testid="lane-card"
                      className="card-hover w-full rounded-lg border border-border/70 bg-card/40 px-3 py-2 text-left">
                      <span className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-ui-sm font-bold">{l.source_region}<ArrowRight size={12} className="text-muted-foreground" />{l.dest_region}</span>
                        <Money value={l.net_benefit_usd} className="text-ui-sm font-semibold text-success" />
                      </span>
                      <span className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <motion.span className="block h-full rounded-full bg-success/80" initial={{ width: 0 }} animate={{ width: `${share * 100}%` }} transition={{ duration: 0.6, ease: "easeInOut" }} />
                      </span>
                      <span className="mt-1 flex flex-wrap gap-x-3 text-ui-2xs text-muted-foreground">
                        <span>{moves(l.opportunities)}</span>
                        <span>{usd(l.value_usd)} value</span>
                        <span>{isNum(l.lead_time_days) ? `${l.lead_time_days} d lead time` : "lead time —"}</span>
                      </span>
                    </button>
                  </motion.li>
                );
              })}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
