import { Boxes, CircleDollarSign, Hourglass } from "lucide-react";
import { useMemo } from "react";
import { Column, DataTable } from "../../components/DataTable";
import { Money } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { KpiTile } from "../../components/KpiTile";
import { SkeletonCard } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { FilterChip } from "../../components/ui";
import type { ApiState } from "../../hooks/useApi";
import { humanize, num } from "../../lib/format";
import type { ExcessPosition } from "../../lib/types";
import { DosBar, Expiry, FilterSelect, isNum } from "./bits";

export interface ExcessData {
  rows: ExcessPosition[];
  totals: { positions: number; excess_value_usd: number; expiry_risk_value_usd: number };
}

export type RiskBucket = ExcessPosition["risk_bucket"];
export const RISKS: RiskBucket[] = ["EXPIRY_RISK", "SLOW_MOVING", "OVERSTOCK"];
const RISK_COLOR: Record<RiskBucket, string> = {
  EXPIRY_RISK: "hsl(var(--destructive))",
  SLOW_MOVING: "hsl(var(--warning))",
  OVERSTOCK: "hsl(var(--info))",
};
const RISK_HELP: Record<RiskBucket, string> = {
  EXPIRY_RISK: "The earliest batch expires before the stock can be sold at this site.",
  SLOW_MOVING: "Demand is too low to burn the stock down within the target days of supply.",
  OVERSTOCK: "More on hand than the target days of supply, but no near-term expiry.",
};

export interface ExcessFilters { franchise: string; region: string; risk: string }

function totalsOf(d: ExcessData | null): ExcessData["totals"] | null {
  if (!d) return null;
  const rows = Array.isArray(d.rows) ? d.rows : [];
  const t = d.totals;
  return {
    positions: isNum(t?.positions) ? t.positions : rows.length,
    excess_value_usd: isNum(t?.excess_value_usd) ? t.excess_value_usd : rows.reduce((a, r) => a + (isNum(r.excess_value_usd) ? r.excess_value_usd : 0), 0),
    expiry_risk_value_usd: isNum(t?.expiry_risk_value_usd)
      ? t.expiry_risk_value_usd
      : rows.filter((r) => r.risk_bucket === "EXPIRY_RISK").reduce((a, r) => a + (isNum(r.excess_value_usd) ? r.excess_value_usd : 0), 0),
  };
}

export function ExcessTab({ state, filters, setFilter, franchises, regions }: {
  state: ApiState<ExcessData>;
  filters: ExcessFilters;
  setFilter: (k: keyof ExcessFilters, v: string) => void;
  franchises: string[];
  regions: string[];
}) {
  const d = state.data;
  const rows = useMemo(() => (Array.isArray(d?.rows) ? d!.rows.filter(Boolean) : []), [d]);
  const totals = totalsOf(d);
  const maxDos = useMemo(() => Math.max(1, ...rows.map((r) => Math.max(isNum(r.days_of_supply) ? r.days_of_supply : 0, isNum(r.target_dos_days) ? r.target_dos_days : 0))), [rows]);

  const columns: Column<ExcessPosition>[] = [
    {
      key: "location_name", header: "Location", sortValue: (r) => r.location_name,
      render: (r) => (
        <span className="block min-w-[150px]">
          <span className="block truncate font-semibold">{r.location_name}</span>
          <span className="text-ui-2xs text-muted-foreground"><span className="font-mono">{r.location_id}</span> · {r.region}</span>
        </span>
      ),
    },
    {
      key: "product_name", header: "Product", sortValue: (r) => r.product_name,
      render: (r) => (
        <span className="block max-w-[260px]">
          <span className="block truncate font-semibold" title={r.product_name}>{r.product_name}</span>
          <span className="block truncate text-ui-2xs text-muted-foreground"><span className="font-mono">{r.sku}</span> · {r.franchise}</span>
        </span>
      ),
    },
    { key: "risk_bucket", header: "Risk", render: (r) => <span title={RISK_HELP[r.risk_bucket]}><StatusChip status={r.risk_bucket} label={humanize(r.risk_bucket)} /></span> },
    { key: "on_hand_units", header: "On hand", format: "num" },
    { key: "monthly_demand_units", header: "Demand / mo", format: "num" },
    {
      key: "days_of_supply", header: "Days of supply vs target", title: "Days of supply on hand against the SKU target (tick)",
      render: (r) => <DosBar value={r.days_of_supply} target={r.target_dos_days} max={maxDos} color={RISK_COLOR[r.risk_bucket] ?? "hsl(var(--warning))"} label="Days of supply" />,
    },
    { key: "excess_units", header: "Excess units", format: "num" },
    { key: "excess_value_usd", header: "Excess value", align: "right", sortValue: (r) => r.excess_value_usd, render: (r) => <Money value={r.excess_value_usd} className="font-semibold" /> },
    { key: "months_to_expiry", header: "Expiry", sortValue: (r) => r.months_to_expiry, render: (r) => <Expiry months={r.months_to_expiry} /> },
  ];

  return (
    <div className="space-y-4" data-testid="excess-tab">
      <div className="grid gap-3 sm:grid-cols-3">
        <KpiTile testId="excess-positions" label="Excess positions" value={totals?.positions} loading={state.loading && !d} icon={<Boxes size={14} />}
          definition="Location × SKU positions holding more than the SKU's target days of supply." />
        <KpiTile testId="excess-value" label="Excess value" value={totals?.excess_value_usd} format="usd" loading={state.loading && !d} icon={<CircleDollarSign size={14} />}
          definition="Units above target × standard cost." />
        <KpiTile testId="excess-expiry" label="Expiry-risk value" value={totals?.expiry_risk_value_usd} format="usd" loading={state.loading && !d} icon={<Hourglass size={14} />} tone="danger"
          definition="Excess value whose earliest batch expires before the site can sell it." />
      </div>

      <div className="flex flex-wrap items-end gap-3" role="search" aria-label="Filter excess positions">
        <FilterSelect label="Franchise" name="franchise" value={filters.franchise} options={franchises} onChange={(v) => setFilter("franchise", v)} allLabel="All franchises" />
        <FilterSelect label="Region" name="region" value={filters.region} options={regions} onChange={(v) => setFilter("region", v)} allLabel="All regions" />
        <div className="flex flex-col gap-1">
          <span className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground" id="risk-label">Risk</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="risk-label">
            <FilterChip active={!filters.risk} onClick={() => setFilter("risk", "")}>All</FilterChip>
            {RISKS.map((r) => (
              <FilterChip key={r} active={filters.risk === r} color={RISK_COLOR[r]} onClick={() => setFilter("risk", filters.risk === r ? "" : r)}>{humanize(r)}</FilterChip>
            ))}
          </div>
        </div>
      </div>

      {state.error && !d ? (
        <ErrorState compact error={state.error} title="Excess positions could not load" onRetry={state.reload} />
      ) : state.loading && !d ? (
        <SkeletonCard lines={8} />
      ) : (
        <DataTable testId="excess-table" caption="Excess positions" columns={columns} rows={rows} rowKey={(r) => r.position_id}
          initialSort={{ key: "excess_value_usd", dir: "desc" }} maxHeight={560}
          empty={<EmptyState title="No excess positions match" message="Nothing above target days of supply for these filters." />} />
      )}
      {rows.length > 0 && <p className="text-ui-2xs text-muted-foreground">{num(rows.length)} positions shown · the tick on each bar is the SKU's target days of supply.</p>}
    </div>
  );
}
