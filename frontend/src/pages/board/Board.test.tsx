import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { LiveProvider } from "../../context/Live";
import { baseRoutes, board, BOARD_CARDS, bodyOf, callsTo, card, detail, meAs, P } from "../../features/requests/__tests__/fixtures";
import { env, Fixture, renderWithApp, stubFetch } from "../../test/render";
import Board from "./Board";
import { dropIntent } from "./dnd";

function routes(extra: Record<string, Fixture> = {}, me = meAs(P["sofia.marchetti"]!)) {
  return baseRoutes(me, { "/api/board": env(board()), ...extra });
}
const col = (id: string) => screen.getAllByTestId("board-column").find((c) => c.getAttribute("data-column") === id)!;
const cardEl = (id: string) => screen.getAllByTestId("board-card").find((c) => c.getAttribute("data-request-id") === id)!;
const boardCalls = (fn: Parameters<typeof callsTo>[0]) => callsTo(fn, "GET", "/api/board").map(([u]) => String(u));

function drag(id: string, to: string) {
  fireEvent.dragStart(cardEl(id));
  fireEvent.dragOver(col(to));
  fireEvent.drop(col(to));
}

describe("Board", () => {
  it("renders the eight columns with counts, value and cards; Closed starts collapsed", async () => {
    stubFetch(routes());
    renderWithApp(<Board />, { route: "/board", path: "/board" });
    await screen.findAllByTestId("board-card");
    const headers = screen.getAllByTestId("column-header").map((h) => h.getAttribute("data-column"));
    expect(headers).toEqual(["DRAFT", "FINANCE", "TRADE", "IBP", "READY_FOR_SAP", "EXECUTION", "DONE", "CLOSED"]);
    const finance = screen.getAllByTestId("column-header").find((h) => h.getAttribute("data-column") === "FINANCE")!;
    expect(within(finance).getByTestId("column-count")).toHaveTextContent("1");
    expect(within(finance).getByText("Finance")).toBeInTheDocument();
    const c = cardEl("XFER-10042");
    expect(c).toHaveTextContent("Cemented Knee System");
    expect(within(c).getByTestId("routing-warning-icon")).toHaveAttribute("aria-label", expect.stringContaining("Out-of-office approver — routed to delegate"));
    expect(within(c).getByTestId("open-questions")).toHaveTextContent("1");
    expect(within(c).getByTestId("comment-count")).toHaveTextContent("3");
    expect(within(c).getByTestId("wave-chip")).toHaveTextContent("Wave 24");
    expect(within(c).getByTestId("sla-badge")).toHaveAttribute("data-sla", "warning");
    expect(within(cardEl("XFER-10043")).getByTestId("stage-progress").querySelectorAll('[data-state="done"]')).toHaveLength(1);
    // Closed is collapsed: its card is hidden until expanded
    expect(screen.queryAllByTestId("board-card").some((k) => k.getAttribute("data-request-id") === "XFER-10047")).toBe(false);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Expand Closed column/ }));
    expect(cardEl("XFER-10047")).toHaveTextContent("REJECTED");
    expect(screen.getByTestId("board-totals")).toHaveTextContent("7 requests");
  });

  it("filters change the board query", async () => {
    const { fn } = stubFetch(routes());
    renderWithApp(<Board />, { route: "/board", path: "/board" });
    await screen.findAllByTestId("board-card");
    const user = userEvent.setup();
    await user.selectOptions(screen.getByTestId("filter-franchise"), "Orthopaedics");
    await waitFor(() => expect(boardCalls(fn)).toContain("/api/board?franchise=Orthopaedics"));
    await user.selectOptions(screen.getByTestId("filter-wave"), "W-2026-24");
    await user.selectOptions(screen.getByTestId("filter-region"), "EMEA");
    await user.click(screen.getByTestId("filter-mine"));
    await waitFor(() => expect(boardCalls(fn)).toContain("/api/board?wave_id=W-2026-24&franchise=Orthopaedics&region=EMEA&mine=true"));
    await user.type(screen.getByTestId("filter-search"), "knee");
    await waitFor(() => expect(boardCalls(fn).at(-1)).toBe("/api/board?wave_id=W-2026-24&franchise=Orthopaedics&region=EMEA&mine=true&q=knee"));
    await user.click(screen.getByTestId("clear-filters"));
    await waitFor(() => expect(boardCalls(fn).at(-1)).toBe("/api/board"));
  });

  it("clicking a card opens the drawer", async () => {
    stubFetch(routes());
    renderWithApp(<Board />, { route: "/board", path: "/board" });
    const user = userEvent.setup();
    await user.click(within(await waitFor(() => cardEl("XFER-10042"))).getByRole("button", { name: /Open XFER-10042/ }));
    const drawer = await screen.findByTestId("request-drawer");
    expect(await within(drawer).findByTestId("request-title")).toHaveTextContent("Cemented Knee System");
    await user.click(within(drawer).getByTestId("drawer-close"));
    await waitFor(() => expect(screen.queryByTestId("request-drawer")).toBeNull());
  });

  it("opens the drawer from ?open= in the URL", async () => {
    stubFetch(routes());
    renderWithApp(<Board />, { route: "/board?open=XFER-10042", path: "/board" });
    expect(await screen.findByTestId("request-title")).toHaveTextContent("Cemented Knee System");
  });

  it("dropping a card on the next column confirms and posts the matching action", async () => {
    const { fn } = stubFetch(routes({ "/api/requests/XFER-10042/actions": detail({ version: 8, column: "TRADE", current_stage: "TRADE", current_assignee: { email: P["james.oconnor"]!.email, display_name: "James O'Connor" } }) }));
    renderWithApp(<Board />, { route: "/board", path: "/board" });
    await screen.findAllByTestId("board-card");
    const before = boardCalls(fn).length;
    drag("XFER-10042", "TRADE");
    const dialog = await screen.findByTestId("action-dialog");
    expect(within(dialog).getByRole("heading", { name: /Approve Finance/ })).toBeInTheDocument();
    await userEvent.setup().click(within(dialog).getByTestId("action-confirm"));
    await waitFor(() => expect(callsTo(fn, "POST", "/api/requests/XFER-10042/actions")).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", "/api/requests/XFER-10042/actions")[0]!)).toEqual({ action: "approve", expected_version: 7 });
    expect(await screen.findByText(/XFER-10042: Approved Finance/)).toBeInTheDocument();
    await waitFor(() => expect(boardCalls(fn).length).toBeGreaterThan(before));
  });

  it("a drop the acting identity may not perform explains who can", async () => {
    const { fn } = stubFetch(routes({ "/api/requests/XFER-10042": env(detail({ allowed_actions: ["nudge"] })) }, meAs(P["ethan.brooks"]!)));
    renderWithApp(<Board />, { route: "/board", path: "/board" });
    await screen.findAllByTestId("board-card");
    drag("XFER-10042", "TRADE");
    expect(await screen.findByText("Only Sofia Marchetti — or a CoE coordinator — can approve Finance.")).toBeInTheDocument();
    expect(screen.getByText(/You can't approve this as Ethan Brooks/)).toBeInTheDocument();
    expect(screen.queryByTestId("action-dialog")).toBeNull();
    expect(callsTo(fn, "POST", "/api/requests/XFER-10042/actions")).toHaveLength(0);
  });

  it("other drops are rejected with a hint and never call the server", async () => {
    const { fn } = stubFetch(routes());
    renderWithApp(<Board />, { route: "/board", path: "/board" });
    await screen.findAllByTestId("board-card");
    drag("XFER-10043", "DRAFT");
    expect(await screen.findByText(/Cards only move forward/)).toBeInTheDocument();
    drag("XFER-10042", "IBP");
    expect(await screen.findByText(/One step at a time — the next step for XFER-10042 is Trade/)).toBeInTheDocument();
    expect(callsTo(fn, "GET", "/api/requests/XFER-1004")).toHaveLength(0);
  });

  it("drop semantics map each column to its action", () => {
    expect(dropIntent(card({ column: "DRAFT", status: "DRAFT" }), "FINANCE")).toEqual({ kind: "action", action: "submit" });
    expect(dropIntent(card({ column: "IBP" }), "READY_FOR_SAP")).toEqual({ kind: "action", action: "approve" });
    expect(dropIntent(card({ column: "READY_FOR_SAP", status: "READY_FOR_SAP" }), "EXECUTION")).toEqual({ kind: "action", action: "send_to_sap" });
    expect(dropIntent(card({ column: "EXECUTION", status: "SAP_POSTED" }), "DONE")).toEqual({ kind: "action", action: "goods_issue" });
    expect(dropIntent(card({ column: "EXECUTION", status: "IN_TRANSIT" }), "DONE")).toEqual({ kind: "action", action: "goods_receipt" });
    expect(dropIntent(card({ column: "FINANCE" }), "CLOSED").kind).toBe("reject");
    expect(dropIntent(card({ column: "DONE", status: "RECEIVED" }), "CLOSED").kind).toBe("reject");
    expect(dropIntent(card({ column: "FINANCE" }), "FINANCE")).toEqual({ kind: "noop" });
  });

  it("group by franchise draws swimlanes", async () => {
    stubFetch(routes());
    renderWithApp(<Board />, { route: "/board?group=franchise", path: "/board" });
    await screen.findAllByTestId("board-card");
    expect(screen.getAllByTestId("board-lane").map((l) => l.getAttribute("data-lane"))).toEqual(["Orthopaedics", "Surgery"]);
  });

  it("a synthetic board shows the amber source pill and blocks drops", async () => {
    const { fn } = stubFetch(routes({ "/api/board": env(board(), "synthetic", "Lakebase unreachable") }));
    renderWithApp(<Board />, { route: "/board", path: "/board" });
    await screen.findAllByTestId("board-card");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "synthetic");
    expect(screen.getByTestId("source-pill").className).toContain("text-warning");
    drag("XFER-10042", "TRADE");
    expect(await screen.findByText("Read-only right now")).toBeInTheDocument();
    expect(callsTo(fn, "GET", "/api/requests/XFER-10042")).toHaveLength(0);
  });

  it("an empty or minimal payload does not crash", async () => {
    stubFetch(routes({ "/api/board": env({}) }));
    const { unmount } = renderWithApp(<Board />, { route: "/board", path: "/board" });
    expect(await screen.findByText("No transfer requests yet")).toBeInTheDocument();
    expect(screen.getAllByTestId("column-header")).toHaveLength(8);
    unmount();
    stubFetch(routes({ "/api/board": env({ columns: [{ id: "FINANCE", cards: [{ request_id: "XFER-1" }] }] }) }));
    renderWithApp(<Board />, { route: "/board", path: "/board" });
    expect(await waitFor(() => cardEl("XFER-1"))).toBeInTheDocument();
  });

  it("live events reload the board and flash the matching card", async () => {
    const event = { event_id: 900, occurred_at: "2026-12-07T10:00:00Z", request_id: "XFER-10042", actor: { email: P["sam.okafor"]!.email, display_name: "Sam Okafor" }, real_user: null, kind: "comment", summary: "Commented", payload: null };
    // the stub replays the same event on every poll, so poll slower than the 350 ms reload debounce
    const { fn } = stubFetch(routes({ "/api/events": { cursor: 900, events: [event] } }));
    renderWithApp(<LiveProvider pollMs={500}><Board /></LiveProvider>, { route: "/board", path: "/board" });
    await screen.findAllByTestId("board-card");
    await waitFor(() => expect(within(cardEl("XFER-10042")).getByTestId("card-flash")).toBeInTheDocument(), { timeout: 3000 });
    await waitFor(() => expect(boardCalls(fn).length).toBeGreaterThan(1), { timeout: 3000 });
    expect(BOARD_CARDS.length).toBe(7);
  });
});
