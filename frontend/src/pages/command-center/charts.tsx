// Command Center charts (recharts, styled through chartTheme so they read as one system).
import { useReducedMotion } from "framer-motion";
import type { ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS, GRID, TOOLTIP } from "../../components/chartTheme";
import { COLUMN_COLOR, COLUMN_LABEL, STAGE_COLOR, STAGE_SHORT, STAGES } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { TrendChart } from "../../components/TrendChart";
import { num, usd } from "../../lib/format";
import type { ColumnId, Lane, Overview, Stage, StageInfo } from "../../lib/types";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** Stage aging and SLA side by side always read in hours (48 h, not "2.0 d"). */
const hrs = (v: number | null | undefined) => (isNum(v) ? `${num(v, Math.abs(v) < 10 && v % 1 !== 0 ? 1 : 0)} h` : "—");
const MONO = "DM Mono, ui-monospace, monospace";

/** "2025-06-01" / "2025-06" → "Jun 25". */
export function monthLabel(v: string | null | undefined): string {
  if (!v) return "—";
  const iso = /^\d{4}-\d{2}$/.test(v) ? `${v}-01T00:00:00Z` : /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
}

interface TipProps { active?: boolean; payload?: ReadonlyArray<{ payload?: unknown }> }

/** Tooltip shell with the shared look; `render` gets the hovered row. */
function tip<T>(render: (row: T) => ReactNode) {
  return function ChartTip({ active, payload }: TipProps) {
    const row = active && payload && payload.length ? (payload[0]?.payload as T | undefined) : undefined;
    if (!row) return null;
    return <div style={TOOLTIP.contentStyle} className="px-3 py-2">{render(row)}</div>;
  };
}

function TipLine({ label, value, color }: { label: string; value: ReactNode; color?: string }) {
  return (
    <div className="flex items-center justify-between gap-4 text-ui-xs">
      <span className="flex items-center gap-1.5 text-muted-foreground">{color && <span className="h-2 w-2 rounded-sm" style={{ background: color }} />}{label}</span>
      <span className="font-mono">{value}</span>
    </div>
  );
}

// ------------------------------------------------------------------ funnel by board column
type FunnelRow = Overview["funnel"][number] & { name: string; short: string; color: string };
/** Axis labels short enough for eight bars side by side; the tooltip shows the full column label. */
const FUNNEL_SHORT: Record<ColumnId, string> = {
  DRAFT: "Draft", FINANCE: "Finance", TRADE: "Trade", IBP: "IBP", READY_FOR_SAP: "Ready", EXECUTION: "In SAP", DONE: "Received", CLOSED: "Closed",
};

export function FunnelChart({ funnel }: { funnel: Overview["funnel"] }) {
  const reduce = useReducedMotion();
  const rows: FunnelRow[] = funnel.filter(Boolean).map((f) => ({
    ...f,
    count: isNum(f.count) ? f.count : 0,
    name: f.label || COLUMN_LABEL[f.column as ColumnId] || String(f.column),
    short: FUNNEL_SHORT[f.column as ColumnId] ?? (f.label || String(f.column)),
    color: COLUMN_COLOR[f.column as ColumnId] ?? "hsl(var(--primary))",
  }));
  if (!rows.length) return <EmptyState compact title="No requests on the board yet" />;
  const Tip = tip<FunnelRow>((r) => (
    <>
      <div className="mb-1 font-semibold">{r.name}</div>
      <TipLine label="Requests" value={num(r.count)} color={r.color} />
      <TipLine label="Value" value={usd(r.value_usd)} />
    </>
  ));
  return (
    <div style={{ width: "100%", height: 250 }} data-testid="funnel-chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 20, right: 8, bottom: 4, left: 0 }}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="short" {...AXIS} interval={0} tick={{ ...AXIS.tick, fontSize: 10 }} />
          <YAxis {...AXIS} width={32} allowDecimals={false} />
          <Tooltip cursor={{ fill: "hsl(var(--muted-foreground) / 0.08)" }} content={Tip} />
          <Bar dataKey="count" name="Requests" radius={[6, 6, 0, 0]} isAnimationActive={!reduce} maxBarSize={56}>
            {rows.map((r) => <Cell key={r.column} fill={r.color} fillOpacity={0.85} />)}
            <LabelList dataKey="count" position="top" style={{ fill: "hsl(var(--foreground))", fontSize: 11, fontFamily: MONO }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ------------------------------------------------------------------ stage aging vs SLA
interface AgingRow { stage: Stage; name: string; avg: number; sla: number | null; open: number; breached: number; color: string }

export function StageAgingChart({ aging, stages }: { aging: Overview["stage_aging"]; stages: StageInfo[] | null | undefined }) {
  const reduce = useReducedMotion();
  const rows: AgingRow[] = STAGES.map((s) => {
    const a = aging.find((x) => x?.stage === s);
    const ref = (stages ?? []).find((x) => x?.stage === s);
    return {
      stage: s, name: STAGE_SHORT[s], color: STAGE_COLOR[s],
      avg: a && isNum(a.avg_hours_in_stage) ? a.avg_hours_in_stage : 0,
      sla: ref && isNum(ref.default_sla_hours) ? ref.default_sla_hours : null,
      open: a && isNum(a.open) ? a.open : 0,
      breached: a && isNum(a.breached) ? a.breached : 0,
    };
  });
  if (!aging.length) return <EmptyState compact title="Nothing in review right now" />;
  const hasSla = rows.some((r) => r.sla !== null);
  const Tip = tip<AgingRow>((r) => (
    <>
      <div className="mb-1 font-semibold">{r.name}</div>
      <TipLine label="Avg time in stage" value={hrs(r.avg)} color={r.color} />
      {r.sla !== null && <TipLine label="SLA" value={hrs(r.sla)} />}
      <TipLine label="Open" value={num(r.open)} />
      <TipLine label="Breached" value={num(r.breached)} />
    </>
  ));
  return (
    <div data-testid="stage-aging-chart">
      <div style={{ width: "100%", height: 210 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 12, right: 8, bottom: 4, left: 0 }} barGap={4}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="name" {...AXIS} />
            <YAxis {...AXIS} width={40} tickFormatter={(v) => `${v} h`} />
            <Tooltip cursor={{ fill: "hsl(var(--muted-foreground) / 0.08)" }} content={Tip} />
            <Bar dataKey="avg" name="Avg hours in stage" radius={[6, 6, 0, 0]} isAnimationActive={!reduce} maxBarSize={44} fill="hsl(var(--primary))">
              {rows.map((r) => <Cell key={r.stage} fill={r.color} fillOpacity={0.88} />)}
            </Bar>
            {hasSla && <Bar dataKey="sla" name="SLA hours" radius={[6, 6, 0, 0]} isAnimationActive={!reduce} maxBarSize={44} fill="hsl(var(--muted-foreground))" fillOpacity={0.28} />}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-ui-2xs text-muted-foreground" data-testid="stage-aging-legend">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-flex gap-0.5" aria-hidden="true">{rows.map((r) => <span key={r.stage} className="h-2.5 w-1.5 rounded-sm" style={{ background: r.color }} />)}</span>
          Avg hours in stage
        </span>
        {hasSla && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-muted-foreground/30" aria-hidden="true" /> Stage SLA</span>}
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {rows.map((r) => {
          const over = r.sla !== null && r.avg > r.sla;
          return (
            <div key={r.stage} className="rounded-lg border border-border/70 px-2.5 py-1.5" data-testid="stage-aging-row" data-stage={r.stage}>
              <div className="flex items-center justify-between gap-1">
                <span className="text-ui-xs font-bold" style={{ color: r.color }}>{r.name}</span>
                <span className={`num text-ui-2xs ${over ? "text-destructive" : "text-muted-foreground"}`}>{hrs(r.avg)}{r.sla !== null ? ` / ${hrs(r.sla)}` : ""}</span>
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-ui-2xs text-muted-foreground">
                <span><span className="num font-semibold text-foreground">{num(r.open)}</span> open</span>
                <span className={r.breached > 0 ? "font-semibold text-destructive" : ""}><span className="num">{num(r.breached)}</span> breached</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ cycle-time trend: legacy vs app
export function CycleTrendChart({ trend }: { trend: Overview["cycle_trend"] }) {
  const rows = trend.filter(Boolean);
  if (rows.length < 2) return <EmptyState compact title="Not enough history for a trend yet" />;
  return (
    <div data-testid="cycle-trend-chart">
      <TrendChart data={rows} x="month" height={250} legend xFormat={monthLabel} yFormat={(v) => `${num(v, 1)} d`} yDomain={[0, "auto"]}
        series={[
          { key: "legacy_avg_days", label: "Legacy process (email)", color: "hsl(var(--warning))", dashed: true },
          { key: "app_avg_days", label: "With this app", color: "hsl(var(--success))", kind: "area" },
        ]} />
    </div>
  );
}

// ------------------------------------------------------------------ value by lane
type LaneRow = Lane & { name: string };

export function LaneValueChart({ lanes, limit = 8 }: { lanes: Lane[]; limit?: number }) {
  const reduce = useReducedMotion();
  const rows: LaneRow[] = lanes
    .filter(Boolean)
    .map((l) => ({ ...l, name: l.lane || `${l.source_region}→${l.dest_region}` }))
    .sort((a, b) => (b.value_usd ?? 0) - (a.value_usd ?? 0))
    .slice(0, limit);
  if (!rows.length) return <EmptyState compact title="No lanes with opportunities" />;
  const Tip = tip<LaneRow>((r) => (
    <>
      <div className="mb-1 font-semibold">{r.name}</div>
      <TipLine label="Value" value={usd(r.value_usd)} color="hsl(var(--info))" />
      <TipLine label="Net benefit" value={usd(r.net_benefit_usd)} color="hsl(var(--success))" />
      <TipLine label="Moves" value={num(r.opportunities)} />
      <TipLine label="Lead time" value={isNum(r.lead_time_days) ? `${r.lead_time_days} d` : "—"} />
    </>
  ));
  return (
    <div style={{ width: "100%", height: 250 }} data-testid="lane-value-chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 12, right: 8, bottom: 4, left: 4 }} barGap={2}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="name" {...AXIS} interval={0} tick={{ ...AXIS.tick, fontSize: 10 }} />
          <YAxis {...AXIS} width={52} tickFormatter={(v) => usd(Number(v))} />
          <Tooltip cursor={{ fill: "hsl(var(--muted-foreground) / 0.08)" }} content={Tip} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar dataKey="value_usd" name="Value" fill="hsl(var(--info))" fillOpacity={0.8} radius={[5, 5, 0, 0]} maxBarSize={30} isAnimationActive={!reduce} />
          <Bar dataKey="net_benefit_usd" name="Net benefit" fill="hsl(var(--success))" fillOpacity={0.85} radius={[5, 5, 0, 0]} maxBarSize={30} isAnimationActive={!reduce} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
