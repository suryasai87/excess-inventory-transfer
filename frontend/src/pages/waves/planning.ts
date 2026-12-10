// Wave planning helpers: capacity math, who may plan a request, and the assign_wave write.
import { apiSend, newIdempotencyKey } from "../../lib/api";
import { usd } from "../../lib/format";
import type { Me, RequestDetail, RequestStatus, RequestSummary, WaveSummary } from "../../lib/types";

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Statuses from which assign_wave is not allowed (CONTRACT §4). */
export const UNPLANNABLE: ReadonlySet<RequestStatus> = new Set<RequestStatus>(["RECEIVED", "REJECTED", "CANCELLED"]);

export interface Capacity { reqUsed: number; valUsed: number; over: boolean }

/** Share of the wave's capacity committed (0..1+) by count and by value. */
export function capacityOf(w: Pick<WaveSummary, "committed_requests" | "capacity_requests" | "committed_value_usd" | "capacity_value_usd">): Capacity {
  const reqUsed = isNum(w.capacity_requests) && w.capacity_requests > 0 && isNum(w.committed_requests) ? w.committed_requests / w.capacity_requests : 0;
  const valUsed = isNum(w.capacity_value_usd) && w.capacity_value_usd > 0 && isNum(w.committed_value_usd) ? w.committed_value_usd / w.capacity_value_usd : 0;
  return { reqUsed, valUsed, over: reqUsed > 1 || valUsed > 1 };
}

/** Warning text when adding `r` would push the wave over capacity, else null. */
export function overCapacityIfAdded(w: WaveSummary, r: Pick<RequestSummary, "value_usd">): string | null {
  const reqs = (isNum(w.committed_requests) ? w.committed_requests : 0) + 1;
  const val = (isNum(w.committed_value_usd) ? w.committed_value_usd : 0) + (isNum(r.value_usd) ? r.value_usd : 0);
  const parts: string[] = [];
  if (isNum(w.capacity_requests) && w.capacity_requests > 0 && reqs > w.capacity_requests) parts.push(`${reqs} / ${w.capacity_requests} requests`);
  if (isNum(w.capacity_value_usd) && w.capacity_value_usd > 0 && val > w.capacity_value_usd) parts.push(`${usd(val)} / ${usd(w.capacity_value_usd)}`);
  return parts.length ? `Over capacity: ${parts.join(" · ")}` : null;
}

/** Wave-level over-capacity message (already committed beyond capacity), else null. */
export function overCapacityNow(w: WaveSummary): string | null {
  const parts: string[] = [];
  if (isNum(w.capacity_requests) && w.capacity_requests > 0 && w.committed_requests > w.capacity_requests) parts.push(`${w.committed_requests} / ${w.capacity_requests} requests`);
  if (isNum(w.capacity_value_usd) && w.capacity_value_usd > 0 && w.committed_value_usd > w.capacity_value_usd) parts.push(`${usd(w.committed_value_usd)} / ${usd(w.capacity_value_usd)}`);
  return parts.length ? parts.join(" · ") : null;
}

export const isCoordinator = (me: Me | null | undefined) => !!(me && (me.can_coordinate || me.is_admin));

/** The requester or a coordinator may (re)plan an open request into an open wave. */
export function canPlan(me: Me | null | undefined, r: RequestSummary, readOnly: boolean): boolean {
  if (readOnly || !me || UNPLANNABLE.has(r.status)) return false;
  return isCoordinator(me) || (!!r.requester?.email && r.requester.email.toLowerCase() === me.email.toLowerCase());
}

/** POST /requests/{id}/actions {action:"assign_wave"} with an Idempotency-Key (wave_id null = back to backlog). */
export function assignWave(r: Pick<RequestSummary, "request_id" | "version">, waveId: string | null): Promise<RequestDetail> {
  return apiSend<RequestDetail>(
    "POST",
    `/requests/${encodeURIComponent(r.request_id)}/actions`,
    { action: "assign_wave", wave_id: waveId, expected_version: r.version },
    { headers: { "Idempotency-Key": newIdempotencyKey() } },
  );
}

/** Whole days from today (UTC) to an ISO date; negative = in the past. */
export function daysFromToday(isoDate: string | null | undefined, now: Date = new Date()): number | null {
  if (!isoDate) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? `${isoDate}T00:00:00Z` : isoDate);
  if (Number.isNaN(d.getTime())) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((d.getTime() - today) / 86_400_000);
}

/** ISO date (YYYY-MM-DD) `n` days after `iso`. */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function todayIso(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString().slice(0, 10);
}
