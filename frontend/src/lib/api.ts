// Thin fetch layer for /api. Reads return the Envelope shape (see types.ts); writes throw ApiError
// with the server's {detail, code} so pages can show 400 / 503 / 403 / 409 distinctly.
// Every request carries the "act as" persona (X-EIT-Act-As) chosen in the navbar, when one is set.
import type { Envelope, Source } from "./types";

export const ACT_AS_KEY = "eit-act-as";

/** The persona email the user acts as (demo personas), or null for the signed-in user. */
export function getActAs(): string | null {
  try { return localStorage.getItem(ACT_AS_KEY) || null; } catch { return null; }
}

function identityHeaders(): Record<string, string> {
  const a = getActAs();
  return a ? { "X-EIT-Act-As": a } : {};
}

/** A fresh idempotency key for one user action (send it as the Idempotency-Key header; retries reuse it). */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class ApiError extends Error {
  status: number;
  code: string;
  detail: string;
  /** The parsed error body (e.g. a 409 duplicate's structured fields). */
  body: unknown;
  constructor(status: number, detail: string, code = "error", body: unknown = null) {
    super(detail || `Request failed (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.body = body;
  }
}

/** Accepts "/overview", "overview" or "/api/overview" and returns "/api/overview". */
export function apiUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  const p = path.startsWith("/") ? path : `/${path}`;
  return p.startsWith("/api/") || p === "/api" ? p : `/api${p}`;
}

/** Build "path?a=1&b=x", skipping null / undefined / "" values. */
export function withQuery(path: string, params: Record<string, string | number | boolean | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === "") continue;
    q.set(k, String(v));
  }
  const s = q.toString();
  if (!s) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${s}`;
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function toError(status: number, body: unknown): ApiError {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    const detail = typeof b.detail === "string" ? b.detail : Array.isArray(b.detail) ? JSON.stringify(b.detail) : `Request failed (${status})`;
    return new ApiError(status, detail, typeof b.code === "string" ? b.code : `http_${status}`, body);
  }
  return new ApiError(status, typeof body === "string" && body.length < 300 ? body : `Request failed (${status})`, `http_${status}`);
}

export async function apiGet<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { ...init, headers: { Accept: "application/json", ...identityHeaders(), ...(init?.headers || {}) } });
  } catch (e) {
    throw new ApiError(0, "The app backend is unreachable — check your connection and retry.", "network");
  }
  const body = await parse(res);
  if (!res.ok) throw toError(res.status, body);
  return body as T;
}

export async function apiSend<T = unknown>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      ...init,
      method,
      headers: { Accept: "application/json", ...identityHeaders(), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(init?.headers || {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError(0, "The app backend is unreachable — nothing was saved.", "network");
  }
  const parsed = await parse(res);
  if (!res.ok) throw toError(res.status, parsed);
  return parsed as T;
}

export const apiPost = <T = unknown>(path: string, body?: unknown) => apiSend<T>("POST", path, body);
export const apiPatch = <T = unknown>(path: string, body?: unknown) => apiSend<T>("PATCH", path, body);
export const apiPut = <T = unknown>(path: string, body?: unknown) => apiSend<T>("PUT", path, body);
export const apiDelete = <T = unknown>(path: string) => apiSend<T>("DELETE", path);

const SOURCES: Source[] = ["lakebase", "warehouse", "synthetic"];

/** True when a response body is the read Envelope ({source, as_of, data}). */
export function isEnvelope(body: unknown): body is Envelope<unknown> {
  return !!body && typeof body === "object" && "data" in (body as object) && SOURCES.includes((body as { source?: Source }).source as Source);
}
