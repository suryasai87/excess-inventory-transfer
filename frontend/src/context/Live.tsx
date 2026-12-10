import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { apiGet } from "../lib/api";
import type { ActivityEvent } from "../lib/types";

/**
 * Real-time feed: polls GET /api/events?since=<cursor> every POLL_MS while the tab is visible and fans new
 * events out to subscribers. Pages refresh themselves with `useLiveReload(reload, match)`.
 */
export const POLL_MS = 4000;
const KEEP = 60;

export interface LiveState {
  /** newest first, at most 60 */
  events: ActivityEvent[];
  cursor: number | null;
  /** last successful poll (ms epoch) — null until the first answer */
  lastOkAt: number | null;
  connected: boolean;
  degradedReason: string | null;
  subscribe: (fn: (events: ActivityEvent[]) => void) => () => void;
}

const Ctx = createContext<LiveState | null>(null);

interface EventsResponse { cursor: number | null; events: ActivityEvent[]; degraded_reason?: string | null }

export function LiveProvider({ children, pollMs = POLL_MS }: { children: ReactNode; pollMs?: number }) {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [lastOkAt, setLastOkAt] = useState<number | null>(null);
  const [connected, setConnected] = useState(false);
  const [degradedReason, setDegraded] = useState<string | null>(null);
  const subs = useRef(new Set<(e: ActivityEvent[]) => void>());
  const cursorRef = useRef<number | null>(null);
  const busy = useRef(false);

  const poll = useCallback(async () => {
    if (busy.current) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    busy.current = true;
    try {
      const since = cursorRef.current;
      const body = await apiGet<EventsResponse>(since === null ? "/events" : `/events?since=${since}&limit=100`);
      const fresh = Array.isArray(body?.events) ? body.events : [];
      if (typeof body?.cursor === "number") {
        cursorRef.current = body.cursor;
        setCursor(body.cursor);
      }
      setConnected(true);
      setLastOkAt(Date.now());
      setDegraded(body?.degraded_reason ?? null);
      if (fresh.length) {
        const newestFirst = [...fresh].sort((a, b) => b.event_id - a.event_id);
        setEvents((prev) => [...newestFirst, ...prev.filter((p) => !newestFirst.some((n) => n.event_id === p.event_id))].slice(0, KEEP));
        // the first answer only primes the cursor; it is history, not news
        if (since !== null) subs.current.forEach((fn) => { try { fn(newestFirst); } catch { /* a bad subscriber must not stop the feed */ } });
      }
    } catch {
      setConnected(false);
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    void poll();
    const id = setInterval(() => { void poll(); }, pollMs);
    const onVis = () => { if (document.visibilityState === "visible") void poll(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onVis); };
  }, [poll, pollMs]);

  const subscribe = useCallback((fn: (e: ActivityEvent[]) => void) => {
    subs.current.add(fn);
    return () => { subs.current.delete(fn); };
  }, []);

  const value = useMemo<LiveState>(() => ({ events, cursor, lastOkAt, connected, degradedReason, subscribe }),
    [events, cursor, lastOkAt, connected, degradedReason, subscribe]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Live state; outside a LiveProvider (unit tests) it is an inert feed. */
export function useLive(): LiveState {
  return useContext(Ctx) ?? INERT;
}

const INERT: LiveState = { events: [], cursor: null, lastOkAt: null, connected: false, degradedReason: null, subscribe: () => () => {} };

/**
 * Call `reload` when live events arrive that `match` (default: any). Debounced so a burst of events
 * triggers one refetch.
 */
export function useLiveReload(reload: () => void, match?: (e: ActivityEvent) => boolean, debounceMs = 350) {
  const { subscribe } = useLive();
  const r = useRef(reload);
  const m = useRef(match);
  r.current = reload;
  m.current = match;
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = subscribe((evs) => {
      if (m.current && !evs.some((e) => m.current!(e))) return;
      if (t) clearTimeout(t);
      t = setTimeout(() => r.current(), debounceMs);
    });
    return () => { off(); if (t) clearTimeout(t); };
  }, [subscribe, debounceMs]);
}
