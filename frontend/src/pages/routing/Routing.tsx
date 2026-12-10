// Routing Rules: the deterministic, business-authored engine that replaced the franchise routing that sent 8–10 days
// of approvals to the wrong person. Rules · Coverage · Insights · "Who approves this?".
import { Grid3x3, Lightbulb, ListChecks, Route as RouteIcon, Sparkles } from "lucide-react";
import { ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ErrorState } from "../../components/ErrorState";
import { PageHeader } from "../../components/PageHeader";
import { SkeletonCard, SkeletonTiles } from "../../components/Skeleton";
import { useAppState } from "../../context/AppState";
import { useLiveReload } from "../../context/Live";
import { useApi } from "../../hooks/useApi";
import type { CoverageCell, RoutingRule, Stage } from "../../lib/types";
import { CoverageTab, type Probe } from "./CoverageTab";
import { readOnlyReason, useGovernAccess } from "./govern-ui";
import { InsightsTab, type InsightsData } from "./InsightsTab";
import { RouteTester, probeToInput, type TesterInput } from "./RouteTester";
import { optionLists } from "./routing-meta";
import { RulesTab } from "./RulesTab";

interface RulesData { rules: RoutingRule[]; coverage: Partial<Record<Stage, CoverageCell[]>> }
type Tab = "rules" | "coverage" | "insights" | "tester";
const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: "rules", label: "Rules", icon: <ListChecks size={14} /> },
  { id: "coverage", label: "Coverage", icon: <Grid3x3 size={14} /> },
  { id: "insights", label: "Insights", icon: <Lightbulb size={14} /> },
  { id: "tester", label: "Who approves this?", icon: <Sparkles size={14} /> },
];
const isTab = (v: string | null): v is Tab => TABS.some((t) => t.id === v);
const LIVE_KINDS = /rule|routing|reroute|person|people|reset|insight/i;

export default function Routing() {
  const { identityKey, reference } = useAppState();
  const access = useGovernAccess();
  const [params, setParams] = useSearchParams();
  const tab: Tab = isTab(params.get("tab")) ? (params.get("tab") as Tab) : "rules";
  const setTab = useCallback((t: Tab) => setParams((p) => { const n = new URLSearchParams(p); n.set("tab", t); return n; }, { replace: true }), [setParams]);

  const rulesApi = useApi<RulesData>("/routing/rules", [identityKey]);
  const insightsApi = useApi<InsightsData>("/routing/insights", [identityKey]);
  const reloadAll = useCallback(() => { rulesApi.reload(); insightsApi.reload(); }, [rulesApi.reload, insightsApi.reload]);
  useLiveReload(reloadAll, (e) => LIVE_KINDS.test(e.kind));

  const rules = useMemo(() => (Array.isArray(rulesApi.data?.rules) ? rulesApi.data!.rules : []), [rulesApi.data]);
  const coverage = rulesApi.data?.coverage;
  const { franchises, regions } = useMemo(() => optionLists(reference, rules), [reference, rules]);
  const readOnly = readOnlyReason(access, rulesApi.source);
  const insights = insightsApi.data;
  const highCount = (insights?.insights ?? []).filter((i) => i.severity === "high").length;

  const nonce = useRef(0);
  const [prefill, setPrefill] = useState<(TesterInput & { nonce: number }) | null>(null);
  const onProbe = useCallback((p: Probe) => {
    nonce.current += 1;
    setPrefill({ ...probeToInput(p, franchises, regions), nonce: nonce.current });
    setTab("tester");
  }, [franchises, regions, setTab]);

  const counts: Partial<Record<Tab, ReactNode>> = {
    rules: rulesApi.data ? rules.length : null,
    insights: insights ? <span className={highCount ? "text-destructive" : ""}>{insights.insights?.length ?? 0}</span> : null,
  };

  let panel: ReactNode;
  if (tab === "insights") {
    panel = insightsApi.error && !insights ? <ErrorState error={insightsApi.error} title="Routing insights could not load" onRetry={insightsApi.reload} />
      : !insights ? <div className="grid gap-3 xl:grid-cols-2"><SkeletonCard lines={4} /><SkeletonCard lines={4} /></div>
      : <InsightsTab data={insights} readOnly={readOnlyReason(access, insightsApi.source)} onApplied={reloadAll} />;
  } else if (tab === "tester") {
    panel = <RouteTester franchises={franchises} regions={regions} prefill={prefill} coverage={coverage} rules={rules} />;
  } else if (rulesApi.error && !rulesApi.data) {
    panel = <ErrorState error={rulesApi.error} title="Routing rules could not load" onRetry={rulesApi.reload} />;
  } else if (!rulesApi.data) {
    panel = <div className="space-y-3"><SkeletonTiles count={3} /><SkeletonCard lines={8} /></div>;
  } else if (tab === "coverage") {
    panel = <CoverageTab coverage={coverage} onProbe={onProbe} />;
  } else {
    panel = <RulesTab rules={rules} readOnly={readOnly} onChanged={reloadAll} onReload={rulesApi.reload} />;
  }

  return (
    <div data-testid="routing-page">
      <PageHeader title="Routing Rules" icon={<RouteIcon size={18} />} eyebrow="Govern" meta={rulesApi}
        why="Approvals reach the right person the first time: a deterministic, business-authored engine routes every step by franchise × region × value band, with delegates, backups and a CoE fallback queue — and a person approves every rule change." />
      <div role="tablist" aria-label="Routing views" className="mb-4 flex flex-wrap gap-1 border-b border-border">
        {TABS.map((t) => {
          const on = t.id === tab;
          return (
            <button key={t.id} type="button" role="tab" id={`routing-tab-${t.id}`} aria-selected={on} aria-controls={`routing-panel-${t.id}`}
              onClick={() => setTab(t.id)} data-testid={`tab-${t.id}`}
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-ui-sm font-semibold transition-colors ${on ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
              {t.icon}{t.label}
              {counts[t.id] !== null && counts[t.id] !== undefined && <span className="rounded-full bg-muted px-1.5 font-mono text-ui-2xs">{counts[t.id]}</span>}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`routing-panel-${tab}`} aria-labelledby={`routing-tab-${tab}`}>{panel}</div>
    </div>
  );
}
