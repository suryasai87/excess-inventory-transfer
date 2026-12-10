import { render, RenderOptions } from "@testing-library/react";
import { ReactElement, ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";
import { AppStateProvider } from "../context/AppState";

export type Fixture = unknown | { __status: number; __body?: unknown } | { __reject: true };

/**
 * Stub fetch by URL prefix ("/api/overview" matches "/api/overview?days=30"); the longest prefix wins.
 * A value of {__status, __body} returns that status; {__reject: true} simulates a network failure;
 * unmatched URLs return 404 {detail}.
 */
export function stubFetch(routes: Record<string, Fixture>) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method || "GET"} ${url}`);
    const key = Object.keys(routes).sort((a, b) => b.length - a.length).find((k) => url.startsWith(k));
    const hit = key ? (routes[key] as Record<string, unknown>) : undefined;
    if (hit && typeof hit === "object" && "__reject" in hit) throw new TypeError("Failed to fetch");
    const status = hit && typeof hit === "object" && "__status" in hit ? (hit.__status as number) : hit === undefined ? 404 : 200;
    const body = hit && typeof hit === "object" && "__status" in hit ? hit.__body ?? { detail: "error", code: "error" } : hit ?? { detail: `no fixture for ${url}` };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls };
}

/** Envelope helper for fixtures. */
export const env = <T,>(data: T, source: "lakebase" | "warehouse" | "synthetic" = "lakebase", degraded_reason?: string) =>
  ({ source, as_of: "2026-12-07T06:00:00Z", degraded_reason: degraded_reason ?? null, data });

/** Render inside MemoryRouter + AppStateProvider (providers via `wrapper`, so rerender keeps state). */
export function renderWithApp(ui: ReactElement, { route = "/", path, ...opts }: { route?: string; path?: string } & Omit<RenderOptions, "wrapper"> = {}) {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[route]}>
      <AppStateProvider>
        {path ? <Routes><Route path={path} element={children} /><Route path="*" element={<div data-testid="navigated-away" />} /></Routes> : children}
      </AppStateProvider>
    </MemoryRouter>
  );
  return render(ui, { wrapper: Wrapper, ...opts });
}

/** Alias kept for the other page tests (same function). */
export const mockFetch = stubFetch;
