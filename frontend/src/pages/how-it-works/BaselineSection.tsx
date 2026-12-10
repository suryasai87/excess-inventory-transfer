import { motion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import { ArrowRight, CalendarClock, Clock, Globe, History, MailX, MessageCircleQuestion, PauseCircle, Route, Scale, TrendingDown, UserCog } from "lucide-react";
import { Card } from "../../components/Card";
import { STAGE_COLOR, STAGE_SHORT, StageBadge, STAGES } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { KpiTile } from "../../components/KpiTile";
import { SkeletonCard, SkeletonTiles } from "../../components/Skeleton";
import { TrendChart } from "../../components/TrendChart";
import type { ApiState } from "../../hooks/useApi";
import { days, humanize, num, pct } from "../../lib/format";
import type { Baseline, CycleMonth, MisrouteCause, Stage } from "../../lib/types";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** "2025-06-01" → "Jun 25". */
export function monthLabel(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(/^\d{4}-\d{2}(-\d{2})?$/.test(v) ? `${v.length === 7 ? `${v}-01` : v}T00:00:00Z` : v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
}

interface Fix { title: string; text: string; icon: LucideIcon }

/** Each legacy misroute cause → the mechanism of this app that now removes it. */
export const CAUSE_FIX: Record<string, Fix> = {
  OUT_OF_OFFICE: {
    title: "Out-of-office delegate",
    text: "An approver who is away today is swapped for their delegate at routing time — logged as an automatic correction, so nobody waits for a return date.",
    icon: CalendarClock,
  },
  APPROVER_CHANGED_ROLE: {
    title: "Inactive approver → backup + rule-fix insight",
    text: "A rule that still points at someone who moved on routes to the rule's backup, and a routing insight proposes the rule change for an audited, one-click fix.",
    icon: UserCog,
  },
  WRONG_FRANCHISE_OWNER: {
    title: "Franchise × region rules + routing preview",
    text: "Every stage resolves from business-authored franchise × region rules, and the planner sees who approves each stage before submitting.",
    icon: Route,
  },
  VALUE_THRESHOLD: {
    title: "Delegation-of-authority value rule",
    text: "A high-priority value-band rule sends large transfers straight to the VP Finance instead of bouncing up from the franchise controller.",
    icon: Scale,
  },
  WRONG_REGION: {
    title: "Region on every rule",
    text: "Finance resolves on the shipping region, Trade and IBP on the receiving region — no guessing which region owns the step.",
    icon: Globe,
  },
  OTHER: {
    title: "Reason-coded reroutes",
    text: "Every manual reroute carries a reason code; repeated reroutes from one rule to the same person surface as a rule-fix insight.",
    icon: History,
  },
};

export interface CauseRow { cause: string; misroutes: number; share: number; avgDelayDays: number | null; stages: Stage[] }

/** Legacy causes come per stage × cause — fold them per cause (shares add, delay weighted by misroutes). */
export function aggregateCauses(causes: MisrouteCause[] | null | undefined): CauseRow[] {
  const by = new Map<string, { misroutes: number; share: number; delayW: number; delayN: number; stages: Set<Stage> }>();
  for (const c of causes ?? []) {
    if (!c || !c.cause) continue;
    const cur = by.get(c.cause) ?? { misroutes: 0, share: 0, delayW: 0, delayN: 0, stages: new Set<Stage>() };
    const n = isNum(c.misroutes) ? c.misroutes : 0;
    cur.misroutes += n;
    if (isNum(c.share)) cur.share += c.share;
    if (isNum(c.avg_delay_days)) { cur.delayW += c.avg_delay_days * (n || 1); cur.delayN += n || 1; }
    if (c.stage) cur.stages.add(c.stage);
    by.set(c.cause, cur);
  }
  return [...by.entries()]
    .map(([cause, v]) => ({
      cause, misroutes: v.misroutes, share: v.share, avgDelayDays: v.delayN ? v.delayW / v.delayN : null,
      stages: STAGES.filter((s) => v.stages.has(s)),
    }))
    .sort((a, b) => b.share - a.share || b.misroutes - a.misroutes);
}

/** Request-weighted average days per stage across the legacy months. */
function stageSplit(monthly: CycleMonth[]): { stage: Stage; days: number }[] {
  let n = 0;
  const sum: Record<Stage, number> = { FINANCE: 0, TRADE: 0, IBP: 0 };
  for (const m of monthly) {
    const w = isNum(m?.requests) && m.requests > 0 ? m.requests : 0;
    if (!w) continue;
    n += w;
    sum.FINANCE += (isNum(m.avg_finance_days) ? m.avg_finance_days : 0) * w;
    sum.TRADE += (isNum(m.avg_trade_days) ? m.avg_trade_days : 0) * w;
    sum.IBP += (isNum(m.avg_ibp_days) ? m.avg_ibp_days : 0) * w;
  }
  if (!n) return [];
  return STAGES.map((s) => ({ stage: s, days: sum[s] / n })).filter((s) => s.days > 0);
}

function WhereTheDaysWent({ monthly }: { monthly: CycleMonth[] }) {
  const split = stageSplit(monthly);
  const total = split.reduce((a, s) => a + s.days, 0);
  if (!split.length || total <= 0) return null;
  return (
    <div data-testid="stage-split">
      <div className="mb-1.5 text-ui-xs font-semibold text-muted-foreground">Where the legacy days went (average per transfer)</div>
      <div className="flex h-7 w-full overflow-hidden rounded-lg border border-border/70">
        {split.map((s, i) => (
          <motion.div key={s.stage} initial={{ width: 0 }} animate={{ width: `${(s.days / total) * 100}%` }}
            transition={{ duration: 0.6, ease: "easeInOut", delay: 0.1 + i * 0.08 }}
            className="flex items-center justify-center overflow-hidden whitespace-nowrap text-ui-2xs font-bold"
            style={{ background: `color-mix(in srgb, ${STAGE_COLOR[s.stage]} 30%, transparent)`, color: STAGE_COLOR[s.stage] }}
            title={`${STAGE_SHORT[s.stage]}: ${days(s.days)}`}>
            {STAGE_SHORT[s.stage]} · {days(s.days)}
          </motion.div>
        ))}
      </div>
    </div>
  );
}

function CauseList({ rows }: { rows: CauseRow[] }) {
  const maxShare = Math.max(0.0001, ...rows.map((r) => r.share));
  return (
    <ul className="space-y-2.5" data-testid="cause-list">
      {rows.map((r, i) => {
        const fix = CAUSE_FIX[r.cause] ?? CAUSE_FIX.OTHER;
        const Icon = fix.icon;
        return (
          <motion.li key={r.cause} data-testid="cause-row" data-cause={r.cause}
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease: "easeOut", delay: 0.1 + i * 0.06 }}
            className="grid items-stretch gap-2 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.25fr)]">
            <div className="rounded-lg border border-destructive/25 bg-destructive/5 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-ui-sm font-bold">{humanize(r.cause)}</span>
                <span className="flex gap-1">{r.stages.map((s) => <StageBadge key={s} stage={s} />)}</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <motion.div className="h-full rounded-full bg-destructive/80" initial={{ width: 0 }} animate={{ width: `${(r.share / maxShare) * 100}%` }}
                  transition={{ duration: 0.6, ease: "easeInOut", delay: 0.2 + i * 0.06 }} />
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-ui-2xs text-muted-foreground">
                <span><span className="num font-semibold text-foreground">{pct(r.share, 0)}</span> of misroutes</span>
                <span><span className="num font-semibold text-foreground">{num(r.misroutes)}</span> cases</span>
                {r.avgDelayDays !== null && <span><span className="num font-semibold text-foreground">{days(r.avgDelayDays)}</span> lost each</span>}
              </div>
            </div>
            <div className="hidden items-center justify-center text-muted-foreground md:flex" aria-hidden="true"><ArrowRight size={18} /></div>
            <div className="rounded-lg border border-success/30 bg-success/5 p-3">
              <div className="flex items-center gap-2 text-ui-sm font-bold text-success">
                <Icon size={15} className="shrink-0" />
                <span><span className="sr-only">Now: </span>{fix.title}</span>
              </div>
              <p className="mt-1 text-ui-xs leading-relaxed text-muted-foreground">{fix.text}</p>
            </div>
          </motion.li>
        );
      })}
    </ul>
  );
}

function CollaborationFix() {
  return (
    <div className="grid items-stretch gap-2 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.25fr)]" data-testid="collaboration-fix">
      <div className="rounded-lg border border-destructive/25 bg-destructive/5 p-3">
        <div className="flex items-center gap-2 text-ui-sm font-bold"><MailX size={15} className="shrink-0 text-destructive" /> Context by email loop</div>
        <p className="mt-1 text-ui-xs leading-relaxed text-muted-foreground">
          An approver who needed context emailed the planner, waited, forwarded, waited again — while the request's clock kept running and nobody else could see the question.
        </p>
      </div>
      <div className="hidden items-center justify-center text-muted-foreground md:flex" aria-hidden="true"><ArrowRight size={18} /></div>
      <div className="rounded-lg border border-success/30 bg-success/5 p-3">
        <div className="flex items-center gap-2 text-ui-sm font-bold text-success">
          <MessageCircleQuestion size={15} className="shrink-0" /> Structured info requests that pause the SLA
        </div>
        <p className="mt-1 text-ui-xs leading-relaxed text-muted-foreground">
          "Request info" opens a question thread on the request, tagged to the stage. The SLA clock pauses <PauseCircle size={11} className="inline align-[-1px]" />,
          the requester (and anyone @mentioned) is notified, and the answer resumes the step — with the whole exchange kept on the record for the next approver.
        </p>
      </div>
    </div>
  );
}

/** "Why it took N days → what changes", driven by GET /api/baseline. */
export function BaselineSection({ state }: { state: ApiState<Baseline> }) {
  const b = state.data;
  if (state.loading && !b) {
    return (
      <div className="space-y-3" data-testid="baseline-loading">
        <SkeletonTiles count={4} />
        <SkeletonCard lines={6} />
      </div>
    );
  }
  if (state.error && !b) {
    return <ErrorState compact title="The legacy baseline could not load" error={state.error} onRetry={state.reload} />;
  }
  const s = b?.summary;
  const monthly = Array.isArray(b?.monthly) ? b!.monthly.filter(Boolean) : [];
  const causes = aggregateCauses(Array.isArray(b?.causes) ? b!.causes : []);
  const avg = isNum(s?.avg_cycle_days) ? s!.avg_cycle_days : null;
  const totalMisroutes = causes.reduce((a, c) => a + c.misroutes, 0);
  const period = monthly.length ? `${monthLabel(monthly[0].month)} – ${monthLabel(monthly[monthly.length - 1].month)}` : null;

  return (
    <Card testId="baseline" icon={<TrendingDown size={16} />}
      title={avg !== null ? `Why a transfer took ${days(avg)} — and what changes` : "Why transfers took so long — and what changes"}
      subtitle={<>Measured on {isNum(s?.requests) ? <span className="num font-semibold text-foreground">{num(s!.requests)}</span> : "the"} legacy transfers approved by email and spreadsheet{period ? `, ${period}` : ""}. Each cause of a misrouted approval maps to the mechanism that now removes it.</>}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile testId="baseline-avg" label="Legacy average cycle time" value={avg} format="days" icon={<Clock size={14} />}
          definition="Average calendar days from submission to the last of the three approvals (Finance → Trade → IBP) in the legacy process."
          spark={monthly.map((m) => (isNum(m.avg_cycle_days) ? m.avg_cycle_days : null))} />
        <KpiTile testId="baseline-p90" label="Legacy p90 cycle time" value={s?.p90_cycle_days} format="days"
          definition="90th percentile of the legacy cycle time — one transfer in ten took at least this long." />
        <KpiTile testId="baseline-misroute" label="Approvals misrouted" value={s?.misroute_rate} format="pct" tone="warning"
          definition="Share of legacy requests where at least one approval went to the wrong person first."
          hint={totalMisroutes ? `${num(totalMisroutes)} misroutes · ${num(s?.misroute_delay_days)} approval-days lost` : undefined} />
        <KpiTile testId="baseline-expired" label="Value expired while waiting" value={s?.expired_value_usd} format="usd" tone="danger"
          definition="Inventory value that passed its expiry date while the transfer request was still waiting for approval." />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-ui-sm font-bold">Misroute causes → the mechanism that removes each</h3>
            <span className="text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">Before → now</span>
          </div>
          {causes.length ? <CauseList rows={causes} /> : <EmptyState compact title="No misroute causes recorded" message="The legacy baseline has no misroute breakdown yet." />}
          <div className="mt-2.5"><CollaborationFix /></div>
        </div>
        <div className="space-y-4">
          <WhereTheDaysWent monthly={monthly} />
          {monthly.length > 1 && (
            <div data-testid="baseline-trend">
              <div className="mb-1 text-ui-xs font-semibold text-muted-foreground">Legacy cycle time by month</div>
              <TrendChart data={monthly} x="month" height={210} legend xFormat={monthLabel} yFormat={(v) => `${num(v, 1)} d`}
                series={[
                  { key: "avg_cycle_days", label: "Average", color: "hsl(var(--warning))", kind: "area" },
                  { key: "p90_cycle_days", label: "p90", color: "hsl(var(--destructive))", dashed: true },
                ]} />
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
