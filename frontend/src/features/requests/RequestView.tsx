// The request body shared by the slide-over drawer and the full page: header, live / write notices, approval stepper,
// the action bar (allowed_actions only), the context brief and the Conversation / Details / Routing / Activity / SAP tabs.
import { AnimatePresence, motion } from "framer-motion";
import { Eye, Maximize2, Radio, TriangleAlert, X } from "lucide-react";
import { ReactNode, useId, useState } from "react";
import { Link } from "react-router-dom";
import { Avatar, Lane, Money, PersonChip, StageBadge, StatusBadge } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Skeleton, SkeletonCard } from "../../components/Skeleton";
import { SourcePill } from "../../components/SourcePill";
import { Tooltip } from "../../components/Tooltip";
import { useAppState } from "../../context/AppState";
import { ago } from "../../lib/format";
import type { RequestDetail, WorkflowAction } from "../../lib/types";
import { ActionBar, ActionDialog, doneMessage } from "./ActionDialog";
import { ApprovalStepper } from "./ApprovalStepper";
import { RoutingWarningIcon, SafePriority, SafeSla, WaveChip } from "./Badges";
import { BriefButton, BriefPanel, useBrief } from "./ContextBrief";
import { Conversation } from "./Conversation";
import { WriteError } from "./errors";
import { useWaves } from "./hooks";
import { activeStep } from "./normalize";
import { ActivityPanel, DetailsPanel, RoutingPanel, SapPanel } from "./panels";
import type { RequestController } from "./useRequestDetail";

type TabId = "conversation" | "details" | "routing" | "activity" | "sap";
interface Notice { tone: "success" | "warning" | "info"; title: string; message?: string }

function Banner({ tone, icon, children, onDismiss, testId }: { tone: "success" | "warning" | "info" | "danger"; icon?: ReactNode; children: ReactNode; onDismiss?: () => void; testId?: string }) {
  const cls = { success: "border-success/40 bg-success/10", warning: "border-warning/45 bg-warning/10", info: "border-info/40 bg-info/10", danger: "border-destructive/45 bg-destructive/10" }[tone];
  return (
    <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.25, ease: "easeOut" }}
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-ui-xs leading-relaxed ${cls}`} role="status" data-testid={testId}>
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <div className="min-w-0 flex-1">{children}</div>
      {onDismiss && <button type="button" onClick={onDismiss} aria-label="Dismiss" className="rounded p-0.5 text-muted-foreground hover:text-foreground"><X size={13} /></button>}
    </motion.div>
  );
}

export function RequestView({ ctl, variant, onClose, onChanged }: {
  ctl: RequestController;
  variant: "drawer" | "page";
  onClose?: () => void;
  onChanged?: (d: RequestDetail) => void;
}) {
  const d = ctl.detail;
  if (!d) {
    if (ctl.error?.status === 404) {
      return <div className="p-4"><EmptyState title={`Request ${ctl.requestId} not found`} message="It may have been removed by a demo reset. Pick another card on the board." action={variant === "page" ? <Link className="text-ui-xs font-semibold text-primary hover:underline" to="/board">Back to the board</Link> : undefined} /></div>;
    }
    if (ctl.error) return <div className="p-4"><ErrorState error={ctl.error} title="This request could not load" onRetry={ctl.reload} /></div>;
    return (
      <div className="space-y-3 p-4" role="status" aria-label="Loading request">
        <Skeleton className="h-4 w-32" /><Skeleton className="h-7 w-2/3" /><Skeleton className="h-4 w-1/2" />
        <SkeletonCard lines={5} /><SkeletonCard lines={3} />
      </div>
    );
  }
  return <Loaded key={d.request_id} d={d} ctl={ctl} variant={variant} onClose={onClose} onChanged={onChanged} />;
}

function Loaded({ d, ctl, variant, onClose, onChanged }: { d: RequestDetail; ctl: RequestController; variant: "drawer" | "page"; onClose?: () => void; onChanged?: (d: RequestDetail) => void }) {
  const { me } = useAppState();
  const waves = useWaves();
  const [tab, setTab] = useState<TabId>("conversation");
  const [pending, setPending] = useState<WorkflowAction | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [storeDown, setStoreDown] = useState<WriteError | null>(null);
  const brief = useBrief(d.request_id);
  const tabsId = useId();
  const step = activeStep(d.steps);
  const readOnly = ctl.meta.source === "synthetic" || me?.kiosk;
  const others = ctl.viewers.filter((v) => v.email !== me?.email);

  const done = (next: RequestDetail, action: WorkflowAction) => {
    const before = d.current_stage;
    ctl.apply(next);
    setNotice({ tone: "success", title: doneMessage(action, next, before) });
    setStoreDown(null);
    onChanged?.(next);
  };
  const conflict = (w: WriteError) => {
    ctl.reload();
    setNotice({ tone: "warning", title: "Updated by someone else", message: w.message });
  };

  const tabs: { id: TabId; label: string; count?: number; dot?: boolean }[] = [
    { id: "conversation", label: "Conversation", count: d.threads.length, dot: d.open_questions > 0 || d.threads.some((t) => t.root.kind === "QUESTION" && !t.root.resolved) },
    { id: "details", label: "Details" },
    { id: "routing", label: "Routing", count: d.reroutes.length || undefined, dot: d.steps.some((s) => s.routing_warnings.length > 0) },
    { id: "activity", label: "Activity", count: d.activity.length },
    { id: "sap", label: "SAP", dot: !!d.sap_order },
  ];

  return (
    <div className="flex min-h-0 flex-col" data-testid="request-view" data-request-id={d.request_id}>
      {/* header */}
      <div className={`space-y-2 ${variant === "drawer" ? "border-b border-border/70 px-4 pb-3 pt-3.5" : ""}`}>
        {variant === "drawer" && (
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <span className="font-mono text-ui-sm font-semibold text-muted-foreground" data-testid="request-id">{d.request_id}</span>
              <SourcePill {...ctl.meta} />
              {ctl.loading && <span className="text-ui-2xs text-muted-foreground" role="status">refreshing…</span>}
            </span>
            <span className="flex items-center gap-1">
              <Link to={`/requests/${encodeURIComponent(d.request_id)}`} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-ui-2xs font-semibold text-muted-foreground hover:bg-accent hover:text-foreground" data-testid="open-full-page">
                <Maximize2 size={12} /> Full page
              </Link>
              <button type="button" onClick={onClose} aria-label="Close request" data-autofocus="" className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground" data-testid="drawer-close">
                <X size={16} />
              </button>
            </span>
          </div>
        )}
        {variant === "drawer" && <h2 className="text-ui-xl font-extrabold leading-tight tracking-tight" data-testid="request-title">{d.title}</h2>}
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <StatusBadge status={d.status} />
          {d.current_stage && <StageBadge stage={d.current_stage} short={false} />}
          {step && <SafeSla state={step.sla_state} dueAt={step.sla_due_at} />}
          <SafePriority priority={d.priority} />
          <Money value={d.value_usd} className="text-ui-sm font-semibold" />
          <Lane from={d.source_location} to={d.dest_location} fromRegion={d.source_region} toRegion={d.dest_region} />
          <WaveChip waveId={d.wave_id} waves={waves.list} size="md" />
          <RoutingWarningIcon warnings={d.routing_warnings} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ui-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">Requested by <PersonChip person={d.requester} size={20} /></span>
            {d.created_at && <span>· created {ago(d.created_at)}</span>}
            {ctl.viewers.length > 0 && (
              <span className="flex items-center gap-1.5" data-testid="viewers">
                <Eye size={12} /> {others.length ? "Also viewing" : "Viewing"}
                <span className="flex -space-x-1.5">
                  {ctl.viewers.slice(0, 5).map((v) => (
                    <Tooltip key={v.email} width={200} content={<span>{v.display_name}{v.email === me?.email ? " (you)" : ""} · since {ago(v.since)}</span>}>
                      <span tabIndex={0}><Avatar person={{ email: v.email, display_name: v.display_name }} size={20} ring /></span>
                    </Tooltip>
                  ))}
                </span>
                {ctl.viewers.length > 5 && <span>+{ctl.viewers.length - 5}</span>}
              </span>
            )}
          </span>
          <BriefButton onClick={() => void brief.generate()} loading={brief.loading} />
        </div>
      </div>

      <div className={`space-y-3 ${variant === "drawer" ? "px-4 py-3" : "pt-4"}`}>
        <AnimatePresence initial={false}>
          {ctl.liveNotice && (
            <Banner key="live" tone="info" icon={<Radio size={13} className="text-info" />} onDismiss={ctl.dismissLiveNotice} testId="live-notice">
              <span className="font-semibold">Updated by {ctl.liveNotice.name} {ago(new Date(ctl.liveNotice.at))}</span>
              {ctl.liveNotice.summary && <span className="text-muted-foreground"> — {ctl.liveNotice.summary}</span>}
            </Banner>
          )}
          {notice && (
            <Banner key="notice" tone={notice.tone} onDismiss={() => setNotice(null)} testId="action-notice">
              <span className="font-semibold">{notice.title}</span>{notice.message && <span className="block text-muted-foreground">{notice.message}</span>}
            </Banner>
          )}
          {(storeDown || readOnly) && (
            <Banner key="store" tone="warning" icon={<TriangleAlert size={13} className="text-warning" />} testId="readonly-banner">
              <span className="font-semibold">{storeDown?.title ?? (me?.kiosk ? "Kiosk mode — this deployment is read-only" : "Read-only — the workflow store is unavailable")}</span>
              <span className="block text-muted-foreground">{storeDown?.message ?? "You are looking at a labelled synthetic copy. Changes are disabled until the store is back."}</span>
            </Banner>
          )}
        </AnimatePresence>

        <section className="glass rounded-xl p-3" aria-label="Approval steps"><ApprovalStepper detail={d} /></section>

        <ActionBar detail={d} onAction={setPending} readOnlyReason={readOnly ? "Actions are disabled while the app is read-only." : null} />

        <BriefPanel state={brief} />

        <div>
          <div role="tablist" aria-label="Request sections" className="flex gap-0.5 overflow-x-auto border-b border-border">
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" id={`${tabsId}-${t.id}`} aria-selected={tab === t.id} aria-controls={`${tabsId}-${t.id}-panel`}
                onClick={() => setTab(t.id)} data-testid={`tab-${t.id}`}
                className={`relative -mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-ui-xs font-semibold transition ${tab === t.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                {t.label}
                {typeof t.count === "number" && t.count > 0 && <span className="rounded-full bg-muted px-1.5 font-mono text-ui-2xs text-muted-foreground">{t.count}</span>}
                {t.dot && <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`${tabsId}-${tab}-panel`} aria-labelledby={`${tabsId}-${tab}`} className="pt-3">
            {tab === "conversation" && <Conversation detail={d} onChanged={ctl.reload} />}
            {tab === "details" && <DetailsPanel detail={d} />}
            {tab === "routing" && <RoutingPanel detail={d} />}
            {tab === "activity" && <ActivityPanel detail={d} />}
            {tab === "sap" && <SapPanel detail={d} />}
          </div>
        </div>
      </div>

      <ActionDialog action={pending} request={d} detail={d} step={step} onClose={() => setPending(null)} onDone={done} onConflict={conflict} onStoreDown={setStoreDown} />
    </div>
  );
}
