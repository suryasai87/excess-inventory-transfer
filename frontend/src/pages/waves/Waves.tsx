import { AnimatePresence, motion, MotionConfig } from "framer-motion";
import { CalendarDays, CalendarPlus, CalendarRange, CheckCircle2, CircleStop, Play, Target, TriangleAlert, X } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Card } from "../../components/Card";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { PageHeader } from "../../components/PageHeader";
import { SkeletonCard, SkeletonTiles } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { useLiveReload } from "../../context/Live";
import { useApi } from "../../hooks/useApi";
import { ApiError } from "../../lib/api";
import { date, num, usd } from "../../lib/format";
import type { RequestSummary, WaveDetail, WaveSummary } from "../../lib/types";
import { assignWave, canPlan, isCoordinator, overCapacityIfAdded } from "./planning";
import { CapacityBar, timingLabel, WaveCards } from "./WaveCards";
import { NewWaveDialog, WaveStatusDialog } from "./WaveDialogs";
import { BacklogPanel, BurndownPanel, VelocityPanel, WaveBoard } from "./WavePanels";

const arr = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v.filter(Boolean) : []);
const READ_ONLY_REASON = "Read-only right now — the live store is unavailable (synthetic view) or the app is in kiosk mode.";

interface Notice { tone: "success" | "warning" | "error"; text: string }
const NOTICE_CLS: Record<Notice["tone"], string> = {
  success: "border-success/40 bg-success/10",
  warning: "border-warning/45 bg-warning/10",
  error: "border-destructive/45 bg-destructive/10",
};

function errorText(e: unknown, r?: RequestSummary): string {
  if (e instanceof ApiError) {
    if (e.code === "version_conflict" && r) return `${r.request_id} changed since this page loaded — the wave has been refreshed, try again.`;
    return e.detail || e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

/** Transfer Waves: two-week planning sprints with capacity, burndown, velocity, a mini board and drag-and-drop planning. */
export default function Waves() {
  const { waveId } = useParams();
  const navigate = useNavigate();
  const { me } = useAppState();
  const list = useApi<WaveSummary[]>("/waves");
  const waves = arr(list.data);
  const selectedId = waveId ?? waves.find((w) => w.status === "ACTIVE")?.wave_id ?? waves[0]?.wave_id ?? null;
  const detail = useApi<WaveDetail>(selectedId ? `/waves/${encodeURIComponent(selectedId)}` : null);
  const reloadAll = useCallback(() => { list.reload(); detail.reload(); }, [list.reload, detail.reload]);
  useLiveReload(reloadAll);

  // ignore a previous wave's detail while the newly selected one loads
  const d = detail.data && detail.data.wave && detail.data.wave.wave_id === selectedId ? detail.data : null;
  const wave: WaveSummary | null = d?.wave ?? waves.find((w) => w.wave_id === selectedId) ?? null;
  const requests = arr(d?.requests);
  const backlog = arr(d?.backlog);
  const closedIds = useMemo(() => new Set(waves.filter((w) => w.status === "CLOSED").map((w) => w.wave_id)), [waves]);

  const coordinator = isCoordinator(me);
  const readOnly = detail.source === "synthetic" || list.source === "synthetic" || !!me?.kiosk;
  const waveOpen = !!wave && wave.status !== "CLOSED";
  const addBlockedReason = !wave ? null : wave.status === "CLOSED" ? "This wave is closed — select an active or planned wave to plan into it." : readOnly ? READ_ONLY_REASON : null;

  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dragged, setDragged] = useState<RequestSummary | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [statusNext, setStatusNext] = useState<"ACTIVE" | "CLOSED" | null>(null);

  const plan = async (r: RequestSummary, target: string | null) => {
    if (!wave) return;
    setBusy((s) => new Set(s).add(r.request_id));
    setNotice(null);
    const warn = target ? overCapacityIfAdded(wave, r) : null;
    try {
      await assignWave(r, target);
      setNotice(target
        ? { tone: warn ? "warning" : "success", text: warn ? `${r.request_id} added to ${wave.name} — ${warn}.` : `${r.request_id} added to ${wave.name}.` }
        : { tone: "success", text: `${r.request_id} moved back to the backlog.` });
      reloadAll();
    } catch (e) {
      setNotice({ tone: "error", text: errorText(e, r) });
      if (e instanceof ApiError && e.status === 409) reloadAll();
    } finally {
      setBusy((s) => { const n = new Set(s); n.delete(r.request_id); return n; });
    }
  };
  const canAdd = (r: RequestSummary) => waveOpen && canPlan(me, r, readOnly);
  const onDropRequest = (id: string) => {
    const r = backlog.find((b) => b.request_id === id);
    setDragged(null);
    if (r && canAdd(r) && !busy.has(r.request_id)) void plan(r, wave!.wave_id);
  };

  const header = (
    <PageHeader title="Transfer Waves" icon={<CalendarRange size={18} />} eyebrow="Sprint-style planning"
      why="Two-week waves give the Demand CoE a shared plan: commit transfers against capacity, watch the burndown, and learn a realistic velocity for the next wave."
      meta={detail.source ? detail : list}
      actions={coordinator ? (
        <Button variant="primary" icon={<CalendarPlus size={14} />} onClick={() => setNewOpen(true)} disabled={readOnly}
          title={readOnly ? READ_ONLY_REASON : "Plan a new two-week wave"} data-testid="new-wave">
          New wave
        </Button>
      ) : undefined} />
  );

  if (list.loading && !list.data) {
    return <div className="space-y-5" data-testid="waves-loading">{header}<SkeletonTiles count={4} /><SkeletonCard lines={8} /></div>;
  }
  if (list.error && !list.data) {
    return <div className="space-y-5">{header}<ErrorState error={list.error} title="Transfer waves could not load" onRetry={list.reload} /></div>;
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="space-y-5" data-testid="waves">
        {header}

        {waves.length ? <WaveCards waves={waves} selectedId={selectedId} /> : (
          <EmptyState title="No transfer waves yet" message={coordinator ? "Plan the first two-week wave to start committing transfers." : "A Demand CoE coordinator plans the waves."}
            action={coordinator ? <Button variant="primary" icon={<CalendarPlus size={14} />} onClick={() => setNewOpen(true)} disabled={readOnly}>New wave</Button> : undefined} />
        )}

        {selectedId && detail.error && !d && (
          <ErrorState error={detail.error} title={detail.error.status === 404 ? `Wave ${selectedId} was not found` : "This wave could not load"}
            onRetry={detail.error.status === 404 ? undefined : detail.reload} />
        )}
        {selectedId && !d && !detail.error && (detail.loading || list.loading) && (
          <div className="grid gap-4 lg:grid-cols-3" data-testid="wave-detail-loading"><SkeletonCard lines={7} className="lg:col-span-2" /><SkeletonCard lines={7} /></div>
        )}

        {d && wave && (
          <div className="space-y-4" data-testid="wave-detail" data-wave={wave.wave_id}>
            <Card testId="wave-summary">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-ui-xl font-extrabold tracking-tight">{wave.name}</h2>
                    <StatusChip status={wave.status} />
                    <span className={`text-ui-xs font-semibold ${wave.status === "ACTIVE" ? "text-primary" : "text-muted-foreground"}`}>{timingLabel(wave)}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-ui-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1"><CalendarDays size={12} /> {date(wave.start_date)} – {date(wave.end_date)}</span>
                    <span><span className="num font-semibold text-foreground">{num(wave.completed_requests)}</span> of {num(wave.committed_requests)} received · {usd(wave.completed_value_usd)} of {usd(wave.committed_value_usd)}</span>
                  </div>
                  {wave.goal && <p className="mt-2 flex items-start gap-1.5 text-ui-sm"><Target size={14} className="mt-0.5 shrink-0 text-primary" /> {wave.goal}</p>}
                </div>
                <div className="flex w-full max-w-sm flex-col gap-2">
                  <CapacityBar label="Requests committed" committed={wave.committed_requests} completed={wave.completed_requests} capacity={wave.capacity_requests} format={(v) => num(v)} />
                  <CapacityBar label="Value committed" committed={wave.committed_value_usd} completed={wave.completed_value_usd} capacity={wave.capacity_value_usd} format={(v) => usd(v)} />
                  {coordinator && wave.status !== "CLOSED" && (
                    <div className="flex justify-end gap-2 pt-1" data-testid="coordinator-actions">
                      {wave.status === "PLANNED" && (
                        <Button size="sm" variant="primary" icon={<Play size={12} />} onClick={() => setStatusNext("ACTIVE")} disabled={readOnly} data-testid="activate-wave">Activate</Button>
                      )}
                      {wave.status === "ACTIVE" && (
                        <Button size="sm" variant="danger" icon={<CircleStop size={12} />} onClick={() => setStatusNext("CLOSED")} disabled={readOnly} data-testid="close-wave">Close wave</Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </Card>

            <AnimatePresence>
              {notice && (
                <motion.div key={notice.text} role={notice.tone === "error" ? "alert" : "status"} data-testid="wave-notice" data-tone={notice.tone}
                  initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.3, ease: "easeOut" }}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-ui-sm ${NOTICE_CLS[notice.tone]}`}>
                  <span className="flex items-center gap-2">
                    {notice.tone === "success" ? <CheckCircle2 size={16} className="text-success" /> : <TriangleAlert size={16} className={notice.tone === "error" ? "text-destructive" : "text-warning"} />}
                    {notice.text}
                  </span>
                  <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="rounded p-1 hover:bg-accent"><X size={14} /></button>
                </motion.div>
              )}
            </AnimatePresence>

            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <Card title="Burndown" subtitle="Requests still to be received in this wave, against an even burn to zero." delay={1}>
                <BurndownPanel burndown={d.burndown} />
              </Card>
              <Card title="Velocity" subtitle="Transfers received per wave — the selected wave is highlighted." delay={2}>
                <VelocityPanel velocity={d.velocity} selectedId={wave.wave_id} closedIds={closedIds} />
              </Card>
            </div>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <Card title={`In ${wave.name}`} subtitle={waveOpen && !readOnly ? "By board column. Drop backlog requests here to plan them into the wave." : "By board column."} delay={3}>
                <WaveBoard wave={wave} requests={requests} dragged={dragged} canDrop={waveOpen && !readOnly && !!dragged && canAdd(dragged)}
                  onDropRequest={onDropRequest} canRemove={(r) => waveOpen && canPlan(me, r, readOnly)} onRemove={(r) => void plan(r, null)} busy={busy} />
              </Card>
              <Card title="Backlog" subtitle="Open requests not planned into any wave — highest priority first." delay={4}>
                <BacklogPanel wave={wave} backlog={backlog} canAdd={canAdd} addBlockedReason={addBlockedReason} busy={busy}
                  onAdd={(r) => void plan(r, wave.wave_id)} onDragStart={(r) => setDragged(r)} onDragEnd={() => setDragged(null)} draggingId={dragged?.request_id ?? null} />
              </Card>
            </div>
          </div>
        )}

        <NewWaveDialog open={newOpen} onClose={() => setNewOpen(false)} waves={waves}
          onCreated={(w) => { setNewOpen(false); list.reload(); if (w?.wave_id) navigate(`/waves/${encodeURIComponent(w.wave_id)}`); }} />
        <WaveStatusDialog wave={statusNext ? wave : null} next={statusNext} onClose={() => setStatusNext(null)}
          onDone={(w) => {
            setStatusNext(null);
            setNotice({ tone: "success", text: `${w?.name ?? wave?.name ?? "The wave"} is now ${(w?.status ?? "updated").toLowerCase()}.` });
            reloadAll();
          }} />
      </div>
    </MotionConfig>
  );
}
