import { AnimatePresence, motion, MotionConfig } from "framer-motion";
import { Boxes, CheckCircle2, PackageSearch, Route, Sparkles, X } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "../../components/PageHeader";
import { useAppState } from "../../context/AppState";
import { NewRequestModal } from "../../features/requests/NewRequestModal";
import { useApi } from "../../hooks/useApi";
import { withQuery } from "../../lib/api";
import type { Lane, Opportunity, RequestDetail } from "../../lib/types";
import { isNum } from "./bits";
import { ExcessData, ExcessFilters, ExcessTab } from "./ExcessTab";
import { LanesTab } from "./LanesTab";
import { MoveFilters, MovesTab, OpportunityData } from "./MovesTab";

type Tab = "moves" | "excess" | "lanes";
const TABS: { id: Tab; label: string; icon: typeof Sparkles }[] = [
  { id: "moves", label: "Recommended moves", icon: Sparkles },
  { id: "excess", label: "Excess positions", icon: Boxes },
  { id: "lanes", label: "Lanes", icon: Route },
];
const isTab = (v: string | null): v is Tab => v === "moves" || v === "excess" || v === "lanes";

/** API row caps — the gold tables are small (tens to a few hundred rows). */
const MOVES_LIMIT = 500;
const EXCESS_LIMIT = 1000;

const uniq = (vals: (string | null | undefined)[]) => [...new Set(vals.filter((v): v is string => !!v))].sort();

/** Excess Inventory: gold's recommended moves, the excess positions behind them and the lanes they travel. */
export default function Opportunities() {
  const { reference, me } = useAppState();
  const [sp, setSp] = useSearchParams();
  const tab: Tab = isTab(sp.get("tab")) ? (sp.get("tab") as Tab) : "moves";
  const get = (k: string) => sp.get(k) ?? "";
  const moveFilters: MoveFilters = { franchise: get("franchise"), source_region: get("source_region"), dest_region: get("dest_region"), q: get("q") };
  const excessFilters: ExcessFilters = { franchise: get("franchise"), region: get("region"), risk: get("risk") };

  const setParams = useCallback((patch: Record<string, string | null>) => {
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "") n.delete(k);
        else n.set(k, v);
      }
      return n;
    }, { replace: true });
  }, [setSp]);
  const setFilter = useCallback((k: string, v: string) => setParams({ [k]: v }), [setParams]);
  const setTab = (t: Tab) => setParams({ tab: t === "moves" ? null : t });

  const movesPath = tab === "moves"
    ? withQuery("/opportunities", { franchise: moveFilters.franchise, source_region: moveFilters.source_region, dest_region: moveFilters.dest_region, q: moveFilters.q.trim(), limit: MOVES_LIMIT })
    : null;
  const moves = useApi<OpportunityData>(movesPath);
  // SKU target days of supply live on the excess positions (material master) — used for the moves' DOS bars.
  const targetsRead = useApi<ExcessData>(tab === "moves" ? withQuery("/excess", { limit: EXCESS_LIMIT }) : null);
  const excessPath = tab === "excess"
    ? withQuery("/excess", { franchise: excessFilters.franchise, region: excessFilters.region, risk: excessFilters.risk, limit: EXCESS_LIMIT })
    : null;
  const excess = useApi<ExcessData>(excessPath);
  const lanes = useApi<Lane[]>(tab === "lanes" ? "/lanes" : null);

  const targets = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of Array.isArray(targetsRead.data?.rows) ? targetsRead.data!.rows : []) {
      if (r && r.sku && isNum(r.target_dos_days) && !m.has(r.sku)) m.set(r.sku, r.target_dos_days);
    }
    return m;
  }, [targetsRead.data]);

  const moveRows = Array.isArray(moves.data?.rows) ? moves.data!.rows : [];
  const franchises = reference?.franchises?.length ? reference.franchises : uniq(moveRows.map((o) => o.franchise));
  const regions = reference?.regions?.length ? reference.regions : uniq(moveRows.flatMap((o) => [o.source_region, o.dest_region]));

  const [target, setTarget] = useState<Opportunity | null>(null);
  const [created, setCreated] = useState<RequestDetail | null>(null);
  const meta = tab === "moves" ? moves : tab === "excess" ? excess : lanes;
  // gold reads fall back to the shipped snapshot independently of the workflow store, so only kiosk mode blocks creation
  const readOnly = !!me?.kiosk;

  return (
    <MotionConfig reducedMotion="user">
      <div className="space-y-5" data-testid="opportunities">
        <PageHeader title="Excess Inventory" icon={<PackageSearch size={18} />} eyebrow="Gold · Unity Catalog → Lakebase serving"
          why="Stock that will expire or sit idle in one region is a shortfall somewhere else. Gold scores every match by write-off avoided net of freight and duty — raise a request straight from a move."
          meta={meta} />

        <div role="tablist" aria-label="Excess inventory views" className="inline-flex flex-wrap gap-1 rounded-xl border border-border bg-card/50 p-1">
          {TABS.map((t) => {
            const on = t.id === tab;
            return (
              <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={on} aria-controls={`panel-${t.id}`} onClick={() => setTab(t.id)}
                className={`relative inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-ui-sm font-semibold transition ${on ? "text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                {on && <motion.span layoutId="opp-tab" className="absolute inset-0 rounded-lg bg-primary shadow" transition={{ type: "spring", stiffness: 500, damping: 30 }} />}
                <t.icon size={14} className="relative" />
                <span className="relative">{t.label}</span>
              </button>
            );
          })}
        </div>

        <AnimatePresence>
          {created && (
            <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3, ease: "easeOut" }}
              role="status" data-testid="created-banner"
              className="flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-2.5 text-ui-sm">
              <span className="flex items-center gap-2"><CheckCircle2 size={16} className="text-success" />
                Request <Link to={`/requests/${created.request_id}`} className="font-mono font-semibold text-primary hover:underline">{created.request_id}</Link> created for {created.opportunity_id ?? "this move"}.
              </span>
              <button type="button" onClick={() => setCreated(null)} aria-label="Dismiss" className="rounded p-1 hover:bg-accent"><X size={14} /></button>
            </motion.div>
          )}
        </AnimatePresence>

        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === "moves" && (
            <MovesTab state={moves} filters={moveFilters} setFilter={setFilter} franchises={franchises} regions={regions} targets={targets}
              onCreate={(o) => { setCreated(null); setTarget(o); }} readOnly={readOnly} />
          )}
          {tab === "excess" && <ExcessTab state={excess} filters={excessFilters} setFilter={setFilter} franchises={franchises} regions={regions} />}
          {tab === "lanes" && (
            <LanesTab state={lanes} regions={reference?.regions}
              onOpenLane={(s, d) => setParams({ tab: null, source_region: s, dest_region: d, franchise: null, q: null })} />
          )}
        </div>

        <NewRequestModal open={target !== null} opportunity={target} onClose={() => setTarget(null)}
          onCreated={(d) => { setTarget(null); setCreated(d); moves.reload(); }} />
      </div>
    </MotionConfig>
  );
}
