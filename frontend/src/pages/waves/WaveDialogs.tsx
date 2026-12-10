import { AnimatePresence, motion } from "framer-motion";
import { CalendarPlus, CircleStop, Play, X } from "lucide-react";
import { FormEvent, ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui";
import { ApiError, apiPatch, apiPost } from "../../lib/api";
import type { WaveSummary } from "../../lib/types";
import { addDays, todayIso } from "./planning";

const INPUT = "h-9 w-full rounded-lg border border-border bg-card/70 px-2.5 text-ui-sm text-foreground outline-none hover:border-foreground/30 focus:border-ring";
const LABEL = "text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground";

function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.detail || e.message;
  return e instanceof Error ? e.message : String(e);
}

/** Modal shell: backdrop, Escape to close, AnimatePresence entrance / exit. */
export function Dialog({ open, onClose, title, icon, children, testId }: {
  open: boolean;
  onClose: () => void;
  title: string;
  icon?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[1500] grid place-items-center p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
          <button type="button" aria-label="Close dialog" className="absolute inset-0 cursor-default bg-background/70 backdrop-blur-sm" onClick={onClose} tabIndex={-1} />
          <motion.div role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid={testId}
            initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 260, damping: 26 }}
            className="relative w-full max-w-lg rounded-2xl border border-border bg-popover p-5 shadow-2xl">
            <div className="mb-4 flex items-start justify-between gap-3">
              <h2 id={titleId} className="flex items-center gap-2 text-ui-lg font-bold">{icon && <span className="text-primary">{icon}</span>}{title}</h2>
              <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"><X size={16} /></button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return <div role="alert" data-testid="dialog-error" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive">{message}</div>;
}

/** Coordinator: plan a new two-week wave. Defaults follow on from the latest wave (dates) and copy its capacity. */
export function NewWaveDialog({ open, onClose, waves, onCreated }: {
  open: boolean;
  onClose: () => void;
  waves: WaveSummary[];
  onCreated: (w: WaveSummary) => void;
}) {
  const ids = { name: useId(), start: useId(), end: useId(), goal: useId(), value: useId(), count: useId() };
  const [form, setForm] = useState({ name: "", start_date: "", end_date: "", goal: "", capacity_value_usd: "", capacity_requests: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // defaults are computed when the dialog opens — a live reload of the wave list must not reset what is typed
  const wavesRef = useRef(waves);
  wavesRef.current = waves;
  useEffect(() => {
    if (!open) return;
    const latest = [...wavesRef.current].filter((w) => w && w.end_date).sort((a, b) => b.end_date.localeCompare(a.end_date))[0];
    const start = latest ? addDays(latest.end_date, 1) : todayIso();
    setForm({
      name: "", goal: "", start_date: start, end_date: addDays(start, 13),
      capacity_value_usd: latest && latest.capacity_value_usd > 0 ? String(latest.capacity_value_usd) : "",
      capacity_requests: latest && latest.capacity_requests > 0 ? String(latest.capacity_requests) : "",
    });
    setErr(null);
    setBusy(false);
  }, [open]);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = Number(form.capacity_value_usd);
    const count = Number(form.capacity_requests);
    if (!form.name.trim()) return setErr("Give the wave a name.");
    if (!form.start_date || !form.end_date || form.end_date < form.start_date) return setErr("The end date must be on or after the start date.");
    if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(count) || count <= 0) return setErr("Capacity needs a positive value (USD) and a whole number of requests.");
    setBusy(true);
    setErr(null);
    try {
      const w = await apiPost<WaveSummary>("/waves", {
        name: form.name.trim(), start_date: form.start_date, end_date: form.end_date, goal: form.goal.trim(),
        capacity_value_usd: value, capacity_requests: count,
      });
      onCreated(w);
    } catch (ex) {
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="New transfer wave" icon={<CalendarPlus size={18} />} testId="new-wave-dialog">
      <form onSubmit={submit} className="space-y-3" noValidate>
        <div className="space-y-1">
          <label htmlFor={ids.name} className={LABEL}>Name</label>
          <input id={ids.name} name="name" className={INPUT} value={form.name} onChange={set("name")} autoFocus required />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor={ids.start} className={LABEL}>Start</label>
            <input id={ids.start} name="start_date" type="date" className={INPUT} value={form.start_date} onChange={set("start_date")} required />
          </div>
          <div className="space-y-1">
            <label htmlFor={ids.end} className={LABEL}>End</label>
            <input id={ids.end} name="end_date" type="date" className={INPUT} value={form.end_date} onChange={set("end_date")} required />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor={ids.goal} className={LABEL}>Goal</label>
          <textarea id={ids.goal} name="goal" rows={2} className={`${INPUT} h-auto py-2`} value={form.goal} onChange={set("goal")} placeholder="What this wave should achieve" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor={ids.value} className={LABEL}>Capacity (USD)</label>
            <input id={ids.value} name="capacity_value_usd" type="number" min={1} step={1000} inputMode="numeric" className={INPUT} value={form.capacity_value_usd} onChange={set("capacity_value_usd")} required />
          </div>
          <div className="space-y-1">
            <label htmlFor={ids.count} className={LABEL}>Capacity (requests)</label>
            <input id={ids.count} name="capacity_requests" type="number" min={1} step={1} inputMode="numeric" className={INPUT} value={form.capacity_requests} onChange={set("capacity_requests")} required />
          </div>
        </div>
        <FormError message={err} />
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy} icon={<CalendarPlus size={14} />}>{busy ? "Creating…" : "Create wave"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Coordinator: activate a planned wave or close the active one (reason recorded; 409 when another wave is ACTIVE). */
export function WaveStatusDialog({ wave, next, onClose, onDone }: {
  wave: WaveSummary | null;
  next: "ACTIVE" | "CLOSED" | null;
  onClose: () => void;
  onDone: (w: WaveSummary) => void;
}) {
  const id = useId();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const open = !!wave && !!next;
  useEffect(() => {
    if (open) { setReason(""); setErr(null); setBusy(false); }
  }, [open]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!wave || !next) return;
    if (!reason.trim()) return setErr("A reason is required — it is recorded in the audit trail.");
    setBusy(true);
    setErr(null);
    try {
      const w = await apiPatch<WaveSummary>(`/waves/${encodeURIComponent(wave.wave_id)}`, { status: next, reason: reason.trim() });
      onDone(w);
    } catch (ex) {
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };
  const activating = next === "ACTIVE";
  return (
    <Dialog open={open} onClose={onClose} title={activating ? `Activate ${wave?.name ?? "wave"}` : `Close ${wave?.name ?? "wave"}`}
      icon={activating ? <Play size={18} /> : <CircleStop size={18} />} testId="wave-status-dialog">
      <form onSubmit={submit} className="space-y-3" noValidate>
        <p className="text-ui-sm text-muted-foreground">
          {activating
            ? "Makes this the active wave — only one wave can be active at a time, so close the current one first."
            : "Closes the wave: open requests stay where they are on the board and can be planned into the next wave."}
        </p>
        <div className="space-y-1">
          <label htmlFor={id} className={LABEL}>Reason</label>
          <textarea id={id} name="reason" rows={2} className={`${INPUT} h-auto py-2`} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus required />
        </div>
        <FormError message={err} />
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant={activating ? "primary" : "danger"} disabled={busy}>{busy ? "Saving…" : activating ? "Activate wave" : "Close wave"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
