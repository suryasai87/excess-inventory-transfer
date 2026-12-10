// Loads one request (GET /api/requests/{id}), applies the RequestDetail returned by actions, reloads on live events
// for this request (with an "Updated by … just now" notice) and keeps a presence heartbeat while it is open.
import { useCallback, useEffect, useRef, useState } from "react";
import type { SourceMeta } from "../../components/SourcePill";
import { useAppState } from "../../context/AppState";
import { useLive } from "../../context/Live";
import { ApiError, apiGet, apiPost, isEnvelope } from "../../lib/api";
import type { RequestDetail, Source, Viewer } from "../../lib/types";
import { normalizeDetail } from "./normalize";

export interface LiveNotice { name: string; summary: string; at: number }

export interface RequestController {
  requestId: string | null;
  detail: RequestDetail | null;
  meta: SourceMeta;
  loading: boolean;
  error: ApiError | null;
  reload: () => void;
  /** Render a RequestDetail returned by a write (ignored if a newer read already landed). */
  apply: (d: RequestDetail) => void;
  liveNotice: LiveNotice | null;
  dismissLiveNotice: () => void;
  viewers: Viewer[];
}

interface State {
  detail: RequestDetail | null;
  source: Source | null;
  as_of: string | null;
  degraded_reason: string | null;
  error: ApiError | null;
}

const EMPTY: State = { detail: null, source: null, as_of: null, degraded_reason: null, error: null };
export const PRESENCE_MS = 15_000;

export function useRequestDetail(requestId: string | null): RequestController {
  const { identityKey, me } = useAppState();
  const [state, setState] = useState<State>(EMPTY);
  const [inflight, setInflight] = useState(0);
  const [liveNotice, setLiveNotice] = useState<LiveNotice | null>(null);
  const counter = useRef(0);
  const lastResolved = useRef(0);
  const idRef = useRef(requestId);
  idRef.current = requestId;

  const load = useCallback(() => {
    const id = idRef.current;
    if (!id) return;
    const started = ++counter.current;
    setInflight((n) => n + 1);
    apiGet<unknown>(`/requests/${encodeURIComponent(id)}`)
      .then((body) => {
        if (idRef.current !== id || started < lastResolved.current) return;
        lastResolved.current = started;
        const env = isEnvelope(body) ? body : null;
        setState({
          detail: normalizeDetail(env ? env.data : body),
          source: env?.source ?? null, as_of: env?.as_of ?? null, degraded_reason: env?.degraded_reason ?? null, error: null,
        });
      })
      .catch((e: unknown) => {
        if (idRef.current !== id || started < lastResolved.current) return;
        const err = e instanceof ApiError ? e : new ApiError(0, e instanceof Error ? e.message : String(e), "client");
        setState((s) => ({ ...s, error: err, detail: err.status === 404 ? null : s.detail }));
      })
      .finally(() => setInflight((n) => Math.max(0, n - 1)));
  }, []);

  // new id → clear and load; identity change → reload (allowed_actions depend on who is acting)
  const prevId = useRef<string | null>(null);
  useEffect(() => {
    if (prevId.current !== requestId) {
      prevId.current = requestId;
      lastResolved.current = ++counter.current;
      setState(EMPTY);
      setLiveNotice(null);
    }
    if (requestId) load();
  }, [requestId, identityKey, load]);

  const apply = useCallback((d: RequestDetail) => {
    const n = normalizeDetail(d);
    if (!n.request_id || n.request_id !== idRef.current) return;
    lastResolved.current = ++counter.current;
    setState((s) => ({ ...s, detail: n, error: null }));
  }, []);

  // live: events for this request → reload; someone else's change → notice
  const { subscribe } = useLive();
  const meEmail = useRef<string | null>(null);
  meEmail.current = me?.email ?? null;
  useEffect(() => {
    if (!requestId) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = subscribe((events) => {
      const mine = events.filter((e) => e.request_id === requestId);
      if (!mine.length) return;
      const other = mine.find((e) => e.actor?.email && e.actor.email !== meEmail.current);
      if (other) setLiveNotice({ name: other.actor.display_name || other.actor.email, summary: other.summary ?? "", at: Date.now() });
      if (t) clearTimeout(t);
      t = setTimeout(load, 300);
    });
    return () => { off(); if (t) clearTimeout(t); };
  }, [requestId, subscribe, load]);

  useEffect(() => {
    if (!liveNotice) return;
    const t = setTimeout(() => setLiveNotice(null), 9000);
    return () => clearTimeout(t);
  }, [liveNotice]);

  const viewers = usePresence(requestId, identityKey);

  return {
    requestId,
    detail: state.detail,
    meta: { source: state.source, as_of: state.as_of, degraded_reason: state.degraded_reason },
    loading: inflight > 0,
    error: state.error,
    reload: load,
    apply,
    liveNotice,
    dismissLiveNotice: () => setLiveNotice(null),
    viewers,
  };
}

/** POST /api/requests/{id}/presence now and every 15 s while open; returns who else is looking. */
export function usePresence(requestId: string | null, identityKey: string): Viewer[] {
  const [viewers, setViewers] = useState<Viewer[]>([]);
  useEffect(() => {
    setViewers([]);
    if (!requestId) return;
    let alive = true;
    const ping = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      apiPost<{ viewers?: Viewer[] }>(`/requests/${encodeURIComponent(requestId)}/presence`)
        .then((r) => { if (alive) setViewers(Array.isArray(r?.viewers) ? r.viewers.filter((v) => v && typeof v.email === "string") : []); })
        .catch(() => { /* presence is best-effort */ });
    };
    ping();
    const id = setInterval(ping, PRESENCE_MS);
    return () => { alive = false; clearInterval(id); };
  }, [requestId, identityKey]);
  return viewers;
}
