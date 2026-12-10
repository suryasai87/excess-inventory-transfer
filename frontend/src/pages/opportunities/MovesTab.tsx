import { motion } from "framer-motion";
import { ChevronDown, ChevronRight, CircleDollarSign, FilePlus2, Package, Search, ShieldCheck, TrendingUp } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Lane, Money } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { KpiTile } from "../../components/KpiTile";
import { SkeletonCard } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import type { ApiState } from "../../hooks/useApi";
import { date, num, usd } from "../../lib/format";
import type { Opportunity } from "../../lib/types";
import { ComplianceFlags, DosPair, Expiry, FilterSelect, isNum, ScoreRing, SortHeader } from "./bits";

export interface OpportunityData {
  rows: Opportunity[];
  totals: { count: number; value_usd: number; net_benefit_usd: number; write_off_avoided_usd: number };
}

export interface MoveFilters { franchise: string; source_region: string; dest_region: string; q: string }

type SortKey = "score" | "product" | "units" | "value" | "net" | "writeoff" | "dos" | "expiry";
const SORT_VALUE: Record<SortKey, (o: Opportunity) => number | string | null> = {
  score: (o) => (isNum(o.score) ? o.score : null),
  product: (o) => o.product_name ?? null,
  units: (o) => (isNum(o.transferable_units) ? o.transferable_units : null),
  value: (o) => (isNum(o.value_usd) ? o.value_usd : null),
  net: (o) => (isNum(o.net_benefit_usd) ? o.net_benefit_usd : null),
  writeoff: (o) => (isNum(o.write_off_avoided_usd) ? o.write_off_avoided_usd : null),
  dos: (o) => (isNum(o.source_days_of_supply) ? o.source_days_of_supply : null),
  expiry: (o) => (isNum(o.months_to_expiry) ? o.months_to_expiry : null),
};

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "score", label: "Score" }, { key: "net", label: "Net benefit" }, { key: "value", label: "Value" },
  { key: "writeoff", label: "Write-off avoided" }, { key: "units", label: "Units" }, { key: "expiry", label: "Months to expiry" },
  { key: "dos", label: "Source days of supply" }, { key: "product", label: "Product" },
];
const defaultDir = (key: SortKey): "asc" | "desc" => (key === "product" || key === "expiry" ? "asc" : "desc");

function sortRows(rows: Opportunity[], key: SortKey, dir: "asc" | "desc"): Opportunity[] {
  const get = SORT_VALUE[key];
  return [...rows].sort((a, b) => {
    const va = get(a), vb = get(b);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
    return dir === "asc" ? c : -c;
  });
}

const sum = (rows: Opportunity[], f: (o: Opportunity) => number | undefined) => rows.reduce((a, o) => a + (isNum(f(o)) ? (f(o) as number) : 0), 0);

/** Totals from the API, falling back to the rows on screen when the API omitted them. */
function totalsOf(d: OpportunityData | null): OpportunityData["totals"] | null {
  if (!d) return null;
  const rows = Array.isArray(d.rows) ? d.rows : [];
  const t = d.totals;
  return {
    count: isNum(t?.count) ? t.count : rows.length,
    value_usd: isNum(t?.value_usd) ? t.value_usd : sum(rows, (o) => o.value_usd),
    net_benefit_usd: isNum(t?.net_benefit_usd) ? t.net_benefit_usd : sum(rows, (o) => o.net_benefit_usd),
    write_off_avoided_usd: isNum(t?.write_off_avoided_usd) ? t.write_off_avoided_usd : sum(rows, (o) => o.write_off_avoided_usd),
  };
}

function Breakdown({ o }: { o: Opportunity }) {
  const items: [string, string][] = [
    ["Value moved", usd(o.value_usd)],
    ["Unit cost", usd(o.unit_cost_usd)],
    ["Freight (est.)", usd(o.freight_est_usd)],
    ["Duty & fees (est.)", usd(o.duty_est_usd)],
    ["Write-off avoided", usd(o.write_off_avoided_usd)],
    ["Net benefit", usd(o.net_benefit_usd)],
    ["Lane lead time", isNum(o.lead_time_days) ? `${o.lead_time_days} d` : "—"],
    ["As of", date(o.as_of)],
  ];
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div>
        <div className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Why this move</div>
        <p className="mt-1 text-ui-sm leading-relaxed" data-testid="rationale">{o.rationale || "No rationale recorded for this move."}</p>
      </div>
      <dl className="grid max-w-md grid-cols-2 gap-x-4 gap-y-1 text-ui-xs">
        {items.map(([k, v]) => (
          <Fragment key={k}>
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="num text-right">{v}</dd>
          </Fragment>
        ))}
      </dl>
    </div>
  );
}

export function MovesTab({ state, filters, setFilter, franchises, regions, targets, onCreate, readOnly }: {
  state: ApiState<OpportunityData>;
  filters: MoveFilters;
  setFilter: (k: keyof MoveFilters, v: string) => void;
  franchises: string[];
  regions: string[];
  /** SKU → target days of supply (from the excess positions) */
  targets: Map<string, number>;
  onCreate: (o: Opportunity) => void;
  readOnly: boolean;
}) {
  const [q, setQ] = useState(filters.q);
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "score", dir: "desc" });
  const [open, setOpen] = useState<Set<string>>(() => new Set());

  // debounce the free-text search into the URL (→ the API query)
  useEffect(() => {
    if (q === filters.q) return;
    const t = setTimeout(() => setFilter("q", q), 300);
    return () => clearTimeout(t);
  }, [q, filters.q, setFilter]);
  useEffect(() => {
    setQ(filters.q);
  }, [filters.q]);

  const d = state.data;
  const rows = useMemo(() => sortRows(Array.isArray(d?.rows) ? d!.rows.filter(Boolean) : [], sort.key, sort.dir), [d, sort]);
  const totals = totalsOf(d);
  const toggleSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === "desc" ? "asc" : "desc" } : { key, dir: defaultDir(key) }));
  const toggleOpen = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const sh = (key: SortKey, label: string, align: "left" | "right" = "left", title?: string) => (
    <SortHeader label={label} active={sort.key === key} dir={sort.dir} onClick={() => toggleSort(key)} align={align} title={title} />
  );

  return (
    <div className="space-y-4" data-testid="moves-tab">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile testId="moves-count" label="Recommended moves" value={totals?.count} loading={state.loading && !d} icon={<Package size={14} />}
          definition="Excess at one site matched to a shortfall at another, for the current filters." />
        <KpiTile testId="moves-value" label="Inventory value" value={totals?.value_usd} format="usd" loading={state.loading && !d} icon={<CircleDollarSign size={14} />}
          definition="Transferable units × standard cost." />
        <KpiTile testId="moves-net" label="Net benefit" value={totals?.net_benefit_usd} format="usd" loading={state.loading && !d} icon={<TrendingUp size={14} />} tone="success"
          definition="Write-off avoided minus estimated freight and duty." />
        <KpiTile testId="moves-writeoff" label="Write-off avoided" value={totals?.write_off_avoided_usd} format="usd" loading={state.loading && !d} icon={<ShieldCheck size={14} />}
          definition="Estimated obsolescence / expiry write-off the moves prevent." />
      </div>

      <div className="flex flex-wrap items-end gap-3" role="search" aria-label="Filter recommended moves">
        <FilterSelect label="Franchise" name="franchise" value={filters.franchise} options={franchises} onChange={(v) => setFilter("franchise", v)} allLabel="All franchises" />
        <FilterSelect label="Source region" name="source_region" value={filters.source_region} options={regions} onChange={(v) => setFilter("source_region", v)} allLabel="Any source" />
        <FilterSelect label="Destination region" name="dest_region" value={filters.dest_region} options={regions} onChange={(v) => setFilter("dest_region", v)} allLabel="Any destination" />
        <div className="flex min-w-[10rem] flex-col gap-1">
          <label htmlFor="moves-sort" className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Sort by</label>
          <select id="moves-sort" name="sort" value={sort.key} onChange={(e) => { const key = e.target.value as SortKey; setSort({ key, dir: defaultDir(key) }); }}
            className="h-8 rounded-lg border border-border bg-card/70 px-2 text-ui-xs font-medium text-foreground outline-none hover:border-foreground/30 focus:border-ring">
            {SORT_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
        </div>
        <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
          <label htmlFor="moves-q" className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Search</label>
          <span className="relative">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input id="moves-q" name="q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="SKU, product, location…"
              className="h-8 w-full rounded-lg border border-border bg-card/70 pl-8 pr-2 text-ui-xs outline-none hover:border-foreground/30 focus:border-ring" />
          </span>
        </div>
      </div>

      {state.error && !d ? (
        <ErrorState compact error={state.error} title="Recommended moves could not load" onRetry={state.reload} />
      ) : state.loading && !d ? (
        <SkeletonCard lines={8} />
      ) : !rows.length ? (
        <EmptyState title="No recommended moves match" message="Widen the filters — or there is no excess matched to a shortfall for this selection." />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border/80" data-testid="moves-table">
          <table className="w-full min-w-[1040px] border-collapse text-ui-sm">
            <caption className="sr-only">Recommended moves</caption>
            <thead className="bg-card/95">
              <tr>
                {sh("score", "Score")}
                {sh("product", "Product · lane")}
                {sh("value", "Value · units", "right", "Inventory value moved (sorts by value); transferable units below")}
                {sh("net", "Net benefit", "right", "Write-off avoided − freight − duty (sorts by net benefit); write-off avoided below")}
                {sh("dos", "Days of supply", "left", "Source → destination days of supply against the SKU target")}
                {sh("expiry", "Expiry", "left", "Months to the earliest batch expiry at the source")}
                <th scope="col" className="whitespace-nowrap border-b border-border px-2.5 py-2 text-left text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Compliance</th>
                <th scope="col" className="whitespace-nowrap border-b border-border px-2.5 py-2 text-right text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Request</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => {
                const isOpen = open.has(o.opportunity_id);
                const target = isNum((o as Opportunity & { target_dos_days?: number }).target_dos_days)
                  ? (o as Opportunity & { target_dos_days?: number }).target_dos_days!
                  : targets.get(o.sku) ?? null;
                return (
                  <Fragment key={o.opportunity_id}>
                    <tr data-testid="move-row" data-opportunity={o.opportunity_id} className={`border-b border-border/50 ${isOpen ? "bg-accent/40" : "hover:bg-accent/30"}`}>
                      <td className="px-2.5 py-2">
                        <span className="flex items-center gap-1.5">
                          <button type="button" onClick={() => toggleOpen(o.opportunity_id)} aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} why ${o.opportunity_id}`}
                            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground" data-testid="expand-row">
                            {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          </button>
                          <ScoreRing score={o.score} />
                        </span>
                      </td>
                      <td className="max-w-[300px] px-2.5 py-2">
                        <div className="truncate font-semibold" title={o.product_name}>{o.product_name}</div>
                        <div className="truncate text-ui-2xs text-muted-foreground"><span className="font-mono">{o.sku}</span> · {o.franchise}{o.product_family ? ` · ${o.product_family}` : ""}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2">
                          <Lane from={o.source_location} to={o.dest_location} fromRegion={o.source_region} toRegion={o.dest_region} />
                          {isNum(o.lead_time_days) && <span className="text-ui-2xs text-muted-foreground">{o.lead_time_days} d lead time</span>}
                        </div>
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={o.value_usd} />
                        <div className="num text-ui-2xs text-muted-foreground">{num(o.transferable_units)} units</div>
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <Money value={o.net_benefit_usd} className="font-semibold text-success" />
                        <div className="whitespace-nowrap text-ui-2xs text-muted-foreground">write-off <span className="num">{usd(o.write_off_avoided_usd)}</span></div>
                      </td>
                      <td className="px-2.5 py-2"><DosPair source={o.source_days_of_supply} dest={o.dest_days_of_supply} target={target} /></td>
                      <td className="px-2.5 py-2"><Expiry months={o.months_to_expiry} /></td>
                      <td className="w-[120px] px-2.5 py-2"><ComplianceFlags registered={o.registered_in_dest} exportClass={o.export_control} /></td>
                      <td className="px-2.5 py-2 text-right">
                        {o.request_id ? (
                          <span className="inline-flex flex-col items-end gap-1">
                            {o.request_status && <StatusChip status={o.request_status} />}
                            <Link to={`/requests/${o.request_id}`} className="font-mono text-ui-xs font-semibold text-primary hover:underline" data-testid="request-link">{o.request_id}</Link>
                          </span>
                        ) : (
                          <Button size="sm" variant="primary" icon={<FilePlus2 size={13} />} onClick={() => onCreate(o)} disabled={readOnly}
                            title={readOnly ? "The app is in read-only kiosk mode." : `Raise a transfer request for ${o.opportunity_id}`}
                            data-testid="create-request">
                            Create request
                          </Button>
                        )}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-border/50 bg-accent/20" data-testid="move-detail">
                        <td colSpan={8} className="px-4 py-0">
                          <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: "easeOut" }} className="py-3">
                            <Breakdown o={o} />
                          </motion.div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
