import { createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Me, WaveDetail, WaveSummary } from "../../lib/types";
import { env, renderWithApp, stubFetch } from "../../test/render";
import { baseRoutes, ETHAN, ME_COORDINATOR, ME_VIEWER, requestDetail, requestSummary, SAM, wave } from "../command-center/testFixtures";
import { capacityOf, overCapacityIfAdded } from "./planning";
import Waves from "./Waves";

const W49 = wave({ wave_id: "W-49", name: "Wave 49", start_date: "2026-11-23", end_date: "2026-12-06", status: "CLOSED", goal: "Clear Q4 expiry-risk stock", committed_requests: 6, completed_requests: 6, completed_value_usd: 1_100_000, committed_value_usd: 1_100_000, days_left: null });
const W50 = wave();
const W51 = wave({ wave_id: "W-51", name: "Wave 51", start_date: "2026-12-21", end_date: "2027-01-03", status: "PLANNED", goal: "APAC & LATAM rebalancing", committed_requests: 2, committed_value_usd: 300_000, completed_requests: 0, completed_value_usd: 0, by_column: { DRAFT: 2 }, days_left: null });
const WAVES: WaveSummary[] = [W49, W50, W51];

const R_FIN = requestSummary({ request_id: "XFER-10001", wave_id: "W-50" });
const R_TRD = requestSummary({ request_id: "XFER-10002", title: "Mapping patches Indianapolis → Venlo", wave_id: "W-50", column: "TRADE", current_stage: "TRADE", version: 5 });
const R_DONE = requestSummary({ request_id: "XFER-10003", title: "Knee trays received in Venlo", wave_id: "W-50", status: "RECEIVED", column: "DONE", current_stage: null, sla_state: "none", current_assignee: null });
const B_ETHAN = requestSummary({ request_id: "XFER-10020", title: "Vision lenses São Paulo → Indianapolis", value_usd: 250_000, priority: "CRITICAL", requester: ETHAN, version: 4 });
const B_SAM = requestSummary({ request_id: "XFER-10021", title: "Surgical staplers Memphis → Venlo", value_usd: 90_000, priority: "LOW", status: "DRAFT", column: "DRAFT", current_stage: null, requester: SAM, version: 1 });

function detail(w: WaveSummary, over: Partial<WaveDetail> = {}): WaveDetail {
  return {
    wave: w,
    requests: [R_FIN, R_TRD, R_DONE],
    backlog: [B_ETHAN, B_SAM],
    burndown: [
      { date: "2026-12-07", remaining_requests: 8, remaining_value_usd: 1_800_000, ideal_requests: 8 },
      { date: "2026-12-08", remaining_requests: 7, remaining_value_usd: 1_600_000, ideal_requests: 7.4 },
      { date: "2026-12-09", remaining_requests: 6, remaining_value_usd: 1_400_000, ideal_requests: 6.8 },
    ],
    velocity: [
      { wave_id: "W-49", name: "Wave 49", completed_requests: 6, completed_value_usd: 1_100_000 },
      { wave_id: "W-50", name: "Wave 50", completed_requests: 2, completed_value_usd: 400_000 },
    ],
    ...over,
  };
}

/** GET fixtures by URL prefix + method-aware write fixtures ("POST /api/…"). */
function stubApi(me: Me, writes: Record<string, unknown> = {}, gets: Record<string, unknown> = {}) {
  const s = stubFetch({
    ...baseRoutes(me), "/api/waves": env(WAVES), "/api/waves/W-50": env(detail(W50)), "/api/waves/W-51": env(detail(W51, { requests: [], burndown: [] })), ...gets,
  });
  const getImpl = s.fn.getMockImplementation()!;
  s.fn.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method || "GET";
    if (method !== "GET") {
      const key = `${method} ${String(input)}`;
      s.calls.push(key);
      const hit = Object.keys(writes).sort((a, b) => b.length - a.length).find((k) => key.startsWith(k));
      const v = hit ? (writes[hit] as { __status?: number; __body?: unknown }) : { __status: 404, __body: { detail: "no write fixture", code: "not_found" } };
      const status = v && typeof v === "object" && "__status" in v ? v.__status! : 200;
      const body = v && typeof v === "object" && "__status" in v ? v.__body : v;
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }
    return getImpl(input, init);
  });
  return s;
}

function writeCall(fn: ReturnType<typeof stubFetch>["fn"], method: string, urlPart: string) {
  const c = fn.mock.calls.find(([u, i]) => (i as RequestInit | undefined)?.method === method && String(u).includes(urlPart));
  if (!c) return null;
  const init = c[1] as RequestInit;
  return { url: String(c[0]), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
}

const render = (route = "/waves") => renderWithApp(<Waves />, { route, path: "/waves/:waveId?" });

describe("Transfer Waves", () => {
  it("lists the waves and opens the ACTIVE one by default", async () => {
    stubApi(ME_COORDINATOR);
    render();
    const cards = await screen.findAllByTestId("wave-card");
    expect(cards.map((c) => c.getAttribute("data-wave"))).toEqual(["W-49", "W-50", "W-51"]);
    expect(cards[1]).toHaveAttribute("aria-current", "page");
    expect(within(cards[1]).getByTestId("status-chip")).toHaveTextContent("ACTIVE");
    expect(cards[1]).toHaveTextContent("11 days left");
    expect(within(cards[1]).getAllByTestId("capacity-bar")[0]).toHaveTextContent("8 / 12");

    const d = await screen.findByTestId("wave-detail");
    expect(d).toHaveAttribute("data-wave", "W-50");
    expect(screen.getByTestId("burndown")).toBeInTheDocument();
    expect(screen.getByTestId("velocity")).toBeInTheDocument();
    expect(screen.getAllByTestId("wave-column").map((c) => c.getAttribute("data-column"))).toEqual(["FINANCE", "TRADE", "DONE"]);
    const backlog = within(screen.getByTestId("backlog")).getAllByTestId("request-mini").map((m) => m.getAttribute("data-request"));
    expect(backlog).toEqual(["XFER-10020", "XFER-10021"]); // critical first
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "lakebase");
  });

  it("selects the wave from the route", async () => {
    stubApi(ME_COORDINATOR);
    render("/waves/W-51");
    expect(await screen.findByTestId("wave-detail")).toHaveAttribute("data-wave", "W-51");
    expect(screen.getByTestId("activate-wave")).toBeInTheDocument();
    expect(screen.queryByTestId("close-wave")).toBeNull();
    expect(screen.getByText("Nothing planned in this wave yet")).toBeInTheDocument();
  });

  it("Add to wave posts assign_wave with the request version and an Idempotency-Key", async () => {
    const s = stubApi(ME_COORDINATOR, { "POST /api/requests/XFER-10020/actions": requestDetail({ ...B_ETHAN, wave_id: "W-50", version: 5 }) });
    render();
    await screen.findByTestId("wave-detail");
    const item = within(screen.getByTestId("backlog")).getAllByTestId("request-mini")[0].parentElement!;
    const before = s.calls.filter((c) => c === "GET /api/waves/W-50").length;
    fireEvent.click(within(item).getByTestId("add-to-wave"));
    await waitFor(() => expect(writeCall(s.fn, "POST", "/actions")).not.toBeNull());
    const call = writeCall(s.fn, "POST", "/actions")!;
    expect(call.url).toBe("/api/requests/XFER-10020/actions");
    expect(call.body).toEqual({ action: "assign_wave", wave_id: "W-50", expected_version: 4 });
    expect(call.headers["Idempotency-Key"]).toMatch(/\S{8,}/);
    expect(await screen.findByTestId("wave-notice")).toHaveTextContent("XFER-10020 added to Wave 50");
    await waitFor(() => expect(s.calls.filter((c) => c === "GET /api/waves/W-50").length).toBeGreaterThan(before));
  });

  it("drag-and-drop from the backlog onto the wave plans the request", async () => {
    const s = stubApi(ME_COORDINATOR, { "POST /api/requests/XFER-10021/actions": requestDetail({ ...B_SAM, wave_id: "W-50" }) });
    render();
    await screen.findByTestId("wave-detail");
    const source = within(screen.getByTestId("backlog")).getAllByTestId("request-mini")[1];
    expect(source).toHaveAttribute("draggable", "true");
    const store: Record<string, string> = {};
    const dataTransfer = { setData: (k: string, v: string) => { store[k] = v; }, getData: (k: string) => store[k] ?? "", effectAllowed: "", dropEffect: "" };
    fireEvent.dragStart(source, { dataTransfer });
    const zone = screen.getByTestId("wave-dropzone");
    expect(await screen.findByTestId("drop-hint")).toHaveTextContent("Drop to add XFER-10021 to Wave 50");
    const over = createEvent.dragOver(zone, { dataTransfer });
    fireEvent(zone, over);
    expect(over.defaultPrevented).toBe(true);
    expect(zone).toHaveAttribute("data-over", "true");
    fireEvent.drop(zone, { dataTransfer });
    await waitFor(() => expect(writeCall(s.fn, "POST", "XFER-10021/actions")).not.toBeNull());
    const call = writeCall(s.fn, "POST", "XFER-10021/actions")!;
    expect(call.body).toEqual({ action: "assign_wave", wave_id: "W-50", expected_version: 1 });
    expect(call.headers["Idempotency-Key"]).toBeTruthy();
  });

  it("Remove from wave sends wave_id null; received requests cannot be removed", async () => {
    const s = stubApi(ME_COORDINATOR, { "POST /api/requests/XFER-10002/actions": requestDetail({ ...R_TRD, wave_id: null }) });
    render();
    await screen.findByTestId("wave-detail");
    const done = screen.getAllByTestId("wave-column").find((c) => c.getAttribute("data-column") === "DONE")!;
    expect(within(done).queryByTestId("remove-from-wave")).toBeNull();
    const trade = screen.getAllByTestId("wave-column").find((c) => c.getAttribute("data-column") === "TRADE")!;
    fireEvent.click(within(trade).getByTestId("remove-from-wave"));
    await waitFor(() => expect(writeCall(s.fn, "POST", "XFER-10002/actions")).not.toBeNull());
    expect(writeCall(s.fn, "POST", "XFER-10002/actions")!.body).toEqual({ action: "assign_wave", wave_id: null, expected_version: 5 });
    expect(await screen.findByTestId("wave-notice")).toHaveTextContent("XFER-10002 moved back to the backlog");
  });

  it("warns when a wave is or would go over capacity", async () => {
    const full = wave({ committed_requests: 12, committed_value_usd: 2_400_000 });
    expect(overCapacityIfAdded(full, B_ETHAN)).toBe("Over capacity: 13 / 12 requests · $2.65M / $2.50M");
    expect(capacityOf(wave({ committed_requests: 13 })).over).toBe(true);
    stubApi(ME_COORDINATOR, {}, { "/api/waves/W-50": env(detail(wave({ committed_requests: 13, committed_value_usd: 2_600_000 }))) });
    render();
    expect(await screen.findByTestId("over-capacity")).toHaveTextContent("Wave 50 is over capacity (13 / 12 requests · $2.60M / $2.50M)");
    const add = within(screen.getByTestId("backlog")).getAllByTestId("add-to-wave")[0];
    expect(add).toHaveAttribute("title", "Over capacity: 14 / 12 requests · $2.85M / $2.50M");
  });

  it("surfaces a version conflict from the server", async () => {
    stubApi(ME_COORDINATOR, { "POST /api/requests/XFER-10020/actions": { __status: 409, __body: { detail: "stale", code: "version_conflict" } } });
    render();
    await screen.findByTestId("wave-detail");
    fireEvent.click(within(screen.getByTestId("backlog")).getAllByTestId("add-to-wave")[0]);
    const notice = await screen.findByTestId("wave-notice");
    expect(notice).toHaveAttribute("data-tone", "error");
    expect(notice).toHaveTextContent("XFER-10020 changed since this page loaded");
  });

  it("hides coordinator controls and others' planning from a non-coordinator", async () => {
    stubApi(ME_VIEWER);
    render();
    await screen.findByTestId("wave-detail");
    expect(screen.queryByTestId("new-wave")).toBeNull();
    expect(screen.queryByTestId("coordinator-actions")).toBeNull();
    expect(screen.queryByTestId("close-wave")).toBeNull();
    expect(screen.queryAllByTestId("add-to-wave")).toHaveLength(0);
    expect(screen.queryAllByTestId("remove-from-wave")).toHaveLength(0);
    expect(within(screen.getByTestId("backlog")).getAllByText("requester / CoE only")).toHaveLength(2);
    expect(within(screen.getByTestId("backlog")).getAllByTestId("request-mini")[0]).toHaveAttribute("draggable", "false");
  });

  it("lets the requester plan their own request", async () => {
    stubApi({ ...ME_VIEWER, email: ETHAN.email, real_email: ETHAN.email, display_name: ETHAN.display_name });
    render();
    await screen.findByTestId("wave-detail");
    expect(screen.queryByTestId("new-wave")).toBeNull();
    expect(within(screen.getByTestId("backlog")).getAllByTestId("add-to-wave")).toHaveLength(1);
  });

  it("closes the active wave with a reason (coordinator)", async () => {
    const s = stubApi(ME_COORDINATOR, { "PATCH /api/waves/W-50": { ...W50, status: "CLOSED" } });
    render();
    await screen.findByTestId("wave-detail");
    fireEvent.click(screen.getByTestId("close-wave"));
    const dialog = await screen.findByTestId("wave-status-dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close wave" }));
    expect(await within(dialog).findByTestId("dialog-error")).toHaveTextContent("A reason is required");
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "Freeze starts Monday" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close wave" }));
    await waitFor(() => expect(writeCall(s.fn, "PATCH", "/api/waves/W-50")).not.toBeNull());
    expect(writeCall(s.fn, "PATCH", "/api/waves/W-50")!.body).toEqual({ status: "CLOSED", reason: "Freeze starts Monday" });
    expect(await screen.findByTestId("wave-notice")).toHaveTextContent("Wave 50 is now closed");
  });

  it("shows the server message when activating conflicts with another active wave", async () => {
    stubApi(ME_COORDINATOR, { "PATCH /api/waves/W-51": { __status: 409, __body: { detail: "Wave 50 is already ACTIVE — close it first.", code: "invalid_transition" } } });
    render("/waves/W-51");
    await screen.findByTestId("wave-detail");
    fireEvent.click(screen.getByTestId("activate-wave"));
    const dialog = await screen.findByTestId("wave-status-dialog");
    fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: "Start APAC early" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Activate wave" }));
    expect(await within(dialog).findByTestId("dialog-error")).toHaveTextContent("Wave 50 is already ACTIVE — close it first.");
  });

  it("creates a new wave from the coordinator modal and opens it", async () => {
    const created = wave({ wave_id: "W-52", name: "Wave 52", status: "PLANNED", start_date: "2027-01-04", end_date: "2027-01-17", committed_requests: 0, committed_value_usd: 0, completed_requests: 0, completed_value_usd: 0, by_column: {}, days_left: null });
    const s = stubApi(ME_COORDINATOR, { "POST /api/waves": created }, { "/api/waves/W-52": env(detail(created, { requests: [], burndown: [], velocity: [] })) });
    render();
    await screen.findByTestId("wave-detail");
    fireEvent.click(screen.getByTestId("new-wave"));
    const dialog = await screen.findByTestId("new-wave-dialog");
    // defaults follow on from the latest wave (W-51 ends 3 Jan) and copy its capacity
    expect(within(dialog).getByLabelText("Start")).toHaveValue("2027-01-04");
    expect(within(dialog).getByLabelText("End")).toHaveValue("2027-01-17");
    expect(within(dialog).getByLabelText("Capacity (requests)")).toHaveValue(12);
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Wave 52" } });
    fireEvent.change(within(dialog).getByLabelText("Goal"), { target: { value: "January cycle-count true-up" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create wave" }));
    await waitFor(() => expect(writeCall(s.fn, "POST", "/api/waves")).not.toBeNull());
    expect(writeCall(s.fn, "POST", "/api/waves")!.body).toEqual({
      name: "Wave 52", start_date: "2027-01-04", end_date: "2027-01-17", goal: "January cycle-count true-up", capacity_value_usd: 2_500_000, capacity_requests: 12,
    });
    await waitFor(() => expect(screen.getByTestId("wave-detail")).toHaveAttribute("data-wave", "W-52"));
  });

  it("survives minimal payloads", async () => {
    stubApi(ME_COORDINATOR, {}, { "/api/waves/W-50": env({ wave: W50, requests: [], backlog: [], burndown: [], velocity: [] }, "synthetic") });
    const { unmount } = render();
    expect(await screen.findByTestId("wave-detail")).toBeInTheDocument();
    expect(screen.getByText("No burndown yet")).toBeInTheDocument();
    expect(screen.getByText("No velocity yet")).toBeInTheDocument();
    expect(screen.getByText("The backlog is empty")).toBeInTheDocument();
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "synthetic");
    expect(screen.getByTestId("close-wave")).toBeDisabled(); // synthetic = read-only
    unmount();

    stubFetch({ ...baseRoutes(ME_COORDINATOR), "/api/waves": env([]) });
    render();
    expect(await screen.findByText("No transfer waves yet")).toBeInTheDocument();
  });

  it("shows not-found for an unknown wave id", async () => {
    stubApi(ME_COORDINATOR, {}, { "/api/waves/W-404": { __status: 404, __body: { detail: "Unknown wave", code: "not_found" } } });
    render("/waves/W-404");
    expect(await screen.findByText("Wave W-404 was not found")).toBeInTheDocument();
  });
});
