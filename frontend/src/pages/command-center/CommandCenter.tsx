import { AnimatePresence, motion, MotionConfig } from "framer-motion";
import {
  Activity, CheckCircle2, CircleDollarSign, Clock, KanbanSquare, LayoutDashboard, MessageCircleQuestion, PackageSearch,
  Route, Timer, TriangleAlert, Truck, X,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Card } from "../../components/Card";
import { ErrorState } from "../../components/ErrorState";
import { KpiTile } from "../../components/KpiTile";
import { PageHeader } from "../../components/PageHeader";
import { SkeletonCard, SkeletonTiles } from "../../components/Skeleton";
import { useAppState } from "../../context/AppState";
import { useLive, useLiveReload } from "../../context/Live";
import { NewRequestModal } from "../../features/requests/NewRequestModal";
import { useApi } from "../../hooks/useApi";
import { days, num } from "../../lib/format";
import type { Opportunity, Overview, RequestDetail } from "../../lib/types";
import { ActivityFeed } from "./ActivityFeed";
import { CycleTrendChart, FunnelChart, LaneValueChart, StageAgingChart } from "./charts";
import { TopOpportunities } from "./TopOpportunities";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const arr = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v.filter(Boolean) : []);

function LiveDot() {
  const { connected } = useLive();
  return (
    <span className={`inline-flex items-center gap-1.5 text-ui-2xs font-bold ${connected ? "text-success" : "text-muted-foreground"}`} data-testid="feed-live">
      <span className="relative inline-flex h-2 w-2">
        {connected && <span className="absolute inset-0 animate-[pulse-ring_1.6s_ease-out_infinite] rounded-full bg-success" />}
        <span className={`relative h-2 w-2 rounded-full ${connected ? "bg-success" : "bg-muted-foreground"}`} />
      </span>
      {connected ? "Live" : "Paused"}
    </span>
  );
}

/** Real-time picture of every transfer in flight: KPIs, funnel, stage aging vs SLA, cycle time vs legacy, lanes, live feed. */
export default function CommandCenter() {
  const { reference, me } = useAppState();
  const ov = useApi<Overview>("/overview");
  useLiveReload(ov.reload);
  const [target, setTarget] = useState<Opportunity | null>(null);
  const [created, setCreated] = useState<RequestDetail | null>(null);

  const o = ov.data;
  const k: Partial<Overview["kpis"]> = o?.kpis ?? {};
  const trend = arr(o?.cycle_trend);
  const app = isNum(k.avg_cycle_days_app) ? k.avg_cycle_days_app : null;
  const legacy = isNum(k.legacy_avg_cycle_days) ? k.legacy_avg_cycle_days : null;
  const breaches = isNum(k.sla_breaches) ? k.sla_breaches : null;
  const readOnly = ov.source === "synthetic" || !!me?.kiosk;

  const header = (
    <PageHeader title="Command Center" icon={<LayoutDashboard size={18} />} eyebrow="Real-time visibility"
      why="Every cross-region transfer in flight — where it is, how long it has waited, what is at risk and what the moves are worth — refreshed live as approvers act."
      meta={ov}
      actions={<Link to="/board" className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card/60 px-3 py-1.5 text-ui-sm font-semibold hover:bg-accent"><KanbanSquare size={14} /> Open the board</Link>} />
  );

  if (ov.loading && !o) {
    return (
      <div className="space-y-5" data-testid="command-center-loading">
        {header}
        <SkeletonTiles count={8} />
        <div className="grid gap-4 lg:grid-cols-2"><SkeletonCard lines={7} /><SkeletonCard lines={7} /></div>
      </div>
    );
  }
  if (ov.error && !o) {
    return <div className="space-y-5">{header}<ErrorState error={ov.error} title="The Command Center could not load" onRetry={ov.reload} /></div>;
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="space-y-5" data-testid="command-center">
        {header}

        <AnimatePresence>
          {created && (
            <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3, ease: "easeOut" }}
              role="status" data-testid="created-banner"
              className="flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-2.5 text-ui-sm">
              <span className="flex items-center gap-2"><CheckCircle2 size={16} className="text-success" />
                Request <Link to={`/requests/${created.request_id}`} className="font-mono font-semibold text-primary hover:underline">{created.request_id}</Link> created{created.status === "IN_REVIEW" ? " and submitted" : " as a draft"}.
              </span>
              <button type="button" onClick={() => setCreated(null)} aria-label="Dismiss" className="rounded p-1 hover:bg-accent"><X size={14} /></button>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="kpi-grid">
          <KpiTile testId="kpi-open" label="Open requests" value={k.open_requests} icon={<KanbanSquare size={14} />} to="/board"
            definition="Transfer requests not yet received, rejected or cancelled — from draft through SAP and transit."
            hint={isNum(k.completed_30d) ? `${num(k.completed_30d)} received in the last 30 days` : undefined} />
          <KpiTile testId="kpi-in-review" label="Value in review" value={k.in_review_value_usd} format="usd" icon={<CircleDollarSign size={14} />} to="/board"
            definition="Inventory value of the requests currently waiting at Finance, Trade compliance or IBP." />
          <KpiTile testId="kpi-cycle" label="Avg cycle time (app)" value={app} format="days" icon={<Clock size={14} />} emphasis
            definition="Average days from submission to the last approval for transfers approved in this app, against the legacy email process."
            delta={app !== null && legacy !== null ? app - legacy : null} deltaFormat="num1" goodWhen="down"
            deltaLabel={legacy !== null ? `days vs ${days(legacy)} legacy` : undefined}
            hint={app === null ? (legacy !== null ? `legacy ${days(legacy)} — no approvals completed yet` : "no approvals completed yet") : undefined}
            spark={trend.map((t) => (isNum(t.app_avg_days) ? t.app_avg_days : null))} />
          <KpiTile testId="kpi-breaches" label="SLA breaches" value={k.sla_breaches} icon={<TriangleAlert size={14} />} to="/inbox"
            tone={breaches !== null && breaches > 0 ? "danger" : "default"}
            definition="Active approval steps past their SLA due time (calendar hours). The clock pauses while a step waits for requested info." />
          <KpiTile testId="kpi-info" label="Open info requests" value={k.info_requests_open} icon={<MessageCircleQuestion size={14} />} to="/inbox"
            definition="Approval steps paused on a question to the requester — answered inline on the request, not by email." />
          <KpiTile testId="kpi-auto" label="Routing auto-corrections" value={k.auto_corrections} icon={<Route size={14} />} to="/routing"
            definition="Approvals the routing engine corrected at submit time — out-of-office delegate, inactive approver's backup, or a routing gap sent to the CoE queue. Each one used to be a misroute."
            hint={isNum(k.manual_reroutes) ? `${num(k.manual_reroutes)} manual reroutes` : undefined} />
          <KpiTile testId="kpi-ready" label="Ready for SAP" value={k.ready_for_sap} icon={<Truck size={14} />} to="/board"
            definition="Fully approved requests waiting for the stock transport order (the SAP connector is simulated)."
            hint={isNum(k.in_execution) ? `${num(k.in_execution)} in SAP / transit` : undefined} />
          <KpiTile testId="kpi-benefit" label="Net benefit in flight" value={k.net_benefit_in_flight_usd} format="usd" icon={<Timer size={14} />} tone="success"
            definition="Write-off avoided minus freight and duty, summed over every open request." />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Funnel by board column" subtitle="Where requests are right now — colours match the board." delay={1}>
            <FunnelChart funnel={arr(o?.funnel)} />
          </Card>
          <Card title="Stage aging vs SLA" subtitle="Average hours the open requests have spent in their current stage, against the stage SLA." delay={2}>
            <StageAgingChart aging={arr(o?.stage_aging)} stages={reference?.stages} />
          </Card>
          <Card title="Cycle time: legacy vs this app" subtitle="Monthly average days from submission to final approval." delay={3}>
            <CycleTrendChart trend={trend} />
          </Card>
          <Card title="Value by lane" subtitle="Recommended-move value and net benefit per region-to-region lane." delay={4}
            actions={<Link to="/opportunities?tab=lanes" className="text-ui-xs font-semibold text-primary hover:underline">All lanes</Link>}>
            <LaneValueChart lanes={arr(o?.lanes)} />
          </Card>
        </div>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <Card title="Recent activity" icon={<Activity size={15} />} subtitle="Approvals, questions, reroutes and SAP events as they happen." delay={5} actions={<LiveDot />}>
            <ActivityFeed history={arr(o?.recent_activity)} />
          </Card>
          <Card title="Top recommended moves" icon={<PackageSearch size={15} />} subtitle="Highest-scoring excess-to-shortfall matches from gold." delay={6}
            actions={<Link to="/opportunities" className="text-ui-xs font-semibold text-primary hover:underline">All moves</Link>}>
            <TopOpportunities rows={arr(o?.top_opportunities)} onCreate={(op) => { setCreated(null); setTarget(op); }}
              disabled={readOnly} disabledReason="Read-only right now — the live store is unavailable or the app is in kiosk mode." />
          </Card>
        </div>

        <NewRequestModal open={target !== null} opportunity={target} onClose={() => setTarget(null)}
          onCreated={(d) => { setTarget(null); setCreated(d); ov.reload(); }} />
      </div>
    </MotionConfig>
  );
}
