// Write errors, by the contract's order (400 → 503 → 403 → 409), turned into what the user should do next.
import { ApiError } from "../../lib/api";

export type WriteErrorKind = "validation" | "store" | "forbidden" | "conflict" | "transition" | "rate_limited" | "duplicate" | "not_found" | "network" | "other";

export interface WriteError { kind: WriteErrorKind; title: string; message: string; code: string; status: number }

const STORE_TITLE: Record<string, string> = {
  kiosk: "Kiosk mode — this deployment is read-only",
  not_provisioned: "The workflow store is not provisioned yet",
  store_unavailable: "The workflow store is unavailable — the app is read-only for now",
};

export function describeWriteError(e: unknown, acting: string): WriteError {
  const err = e instanceof ApiError ? e : new ApiError(0, e instanceof Error ? e.message : String(e), "client");
  const base = { code: err.code, status: err.status };
  const detail = err.detail || err.message;
  if (err.status === 0) return { ...base, kind: "network", title: "Backend unreachable — nothing was saved", message: `${detail} Retrying is safe: the same confirmation key is reused, so it can never apply twice.` };
  if (err.status === 400 || err.status === 422) return { ...base, kind: "validation", title: "Check the form", message: detail };
  if (err.status === 503) return { ...base, kind: "store", title: STORE_TITLE[err.code] ?? STORE_TITLE.store_unavailable!, message: detail };
  if (err.status === 403) return { ...base, kind: "forbidden", title: `You can't do this as ${acting}`, message: detail };
  if (err.status === 404) return { ...base, kind: "not_found", title: "Not found", message: detail };
  if (err.status === 409) {
    if (err.code === "version_conflict") return { ...base, kind: "conflict", title: "Updated by someone else", message: "This request changed while you were looking at it. The latest version has been loaded — review it and try again." };
    if (err.code === "rate_limited") return { ...base, kind: "rate_limited", title: "Already nudged recently", message: detail };
    if (err.code === "duplicate") return { ...base, kind: "duplicate", title: "Already exists", message: detail };
    return { ...base, kind: "transition", title: "Not possible in the current state", message: detail };
  }
  return { ...base, kind: "other", title: `Request failed (${err.status})`, message: detail };
}

/** First request id mentioned in a message ("… already has a live request XFER-10042"). */
export function requestIdIn(text: string | null | undefined): string | null {
  return /XFER-\d+/.exec(text ?? "")?.[0] ?? null;
}
