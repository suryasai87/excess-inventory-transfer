import { motion } from "framer-motion";
import { CalendarDays, TriangleAlert } from "lucide-react";
import { Link } from "react-router-dom";
import { StatusChip } from "../../components/StatusChip";
import { date, num, shortDate, usd } from "../../lib/format";
import type { WaveSummary } from "../../lib/types";
import { capacityOf, daysFromToday, isNum } from "./planning";

/** Committed vs capacity bar; the completed share is drawn inside it. */
export function CapacityBar({ label, committed, completed, capacity, format }: {
  label: string;
  committed: number;
  completed: number;
  capacity: number;
  format: (v: number) => string;
}) {
  const cap = isNum(capacity) && capacity > 0 ? capacity : 0;
  const used = cap ? committed / cap : 0;
  const done = cap ? completed / cap : 0;
  const over = used > 1;
  return (
    <div data-testid="capacity-bar" data-over={over ? "true" : "false"}>
      <div className="flex items-baseline justify-between gap-2 text-ui-2xs">
        <span className="text-muted-foreground">{label}</span>
        <span className={`num ${over ? "font-semibold text-destructive" : ""}`}>{format(committed)} / {cap ? format(cap) : "—"}</span>
      </div>
      <div className="relative mt-1 h-2 w-full overflow-hidden rounded-full bg-muted" role="meter" aria-label={`${label} committed`}
        aria-valuemin={0} aria-valuemax={cap || 1} aria-valuenow={Math.min(committed, cap || committed)}>
        <motion.div className={`absolute inset-y-0 left-0 rounded-full ${over ? "bg-destructive/80" : "bg-primary/70"}`}
          initial={{ width: 0 }} animate={{ width: `${Math.min(100, used * 100)}%` }} transition={{ duration: 0.6, ease: "easeInOut" }} />
        <motion.div className="absolute inset-y-0 left-0 rounded-full bg-success"
          initial={{ width: 0 }} animate={{ width: `${Math.min(100, done * 100)}%` }} transition={{ duration: 0.6, ease: "easeInOut", delay: 0.1 }} />
      </div>
    </div>
  );
}

export function timingLabel(w: WaveSummary): string {
  if (w.status === "CLOSED") return `Closed · ended ${date(w.end_date)}`;
  if (w.status === "ACTIVE") return isNum(w.days_left) ? `${num(w.days_left)} day${w.days_left === 1 ? "" : "s"} left` : "In progress";
  const until = daysFromToday(w.start_date);
  return until !== null && until > 0 ? `Starts in ${until} day${until === 1 ? "" : "s"}` : "Planned";
}

/** The wave list: one card per wave, the selected one ringed. */
export function WaveCards({ waves, selectedId }: { waves: WaveSummary[]; selectedId: string | null }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="wave-cards">
      {waves.map((w, i) => {
        const sel = w.wave_id === selectedId;
        const cap = capacityOf(w);
        return (
          <motion.div key={w.wave_id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: "easeOut", delay: 0.05 * i }} whileHover={{ y: -2 }}>
            <Link to={`/waves/${encodeURIComponent(w.wave_id)}`} data-testid="wave-card" data-wave={w.wave_id} aria-current={sel ? "page" : undefined}
              className={`glass card-hover flex h-full flex-col gap-2 rounded-xl p-3.5 ${sel ? "ring-2 ring-primary/70 shadow-[0_0_28px_hsl(var(--primary)/0.14)]" : ""}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-ui-md font-bold">{w.name}</div>
                  <div className="mt-0.5 flex items-center gap-1 text-ui-2xs text-muted-foreground">
                    <CalendarDays size={11} /> {shortDate(w.start_date)} – {date(w.end_date)}
                  </div>
                </div>
                <StatusChip status={w.status} />
              </div>
              {w.goal && <p className="line-clamp-2 text-ui-xs leading-relaxed text-muted-foreground" title={w.goal}>{w.goal}</p>}
              <div className="mt-auto space-y-1.5">
                <CapacityBar label="Requests" committed={w.committed_requests} completed={w.completed_requests} capacity={w.capacity_requests} format={(v) => num(v)} />
                <CapacityBar label="Value" committed={w.committed_value_usd} completed={w.completed_value_usd} capacity={w.capacity_value_usd} format={(v) => usd(v)} />
              </div>
              <div className="flex items-center justify-between gap-2 text-ui-2xs">
                <span className={w.status === "ACTIVE" ? "font-semibold text-primary" : "text-muted-foreground"}>{timingLabel(w)}</span>
                {cap.over && <span className="inline-flex items-center gap-1 font-semibold text-destructive"><TriangleAlert size={11} /> over capacity</span>}
              </div>
            </Link>
          </motion.div>
        );
      })}
    </div>
  );
}
