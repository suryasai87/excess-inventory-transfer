import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { baseRoutes, bodyOf, callsTo, detail, headerOf, inbox, meAs, P, summary } from "../../features/requests/__tests__/fixtures";
import { env, Fixture, renderWithApp, stubFetch } from "../../test/render";
import InboxPage from "./InboxPage";

function routes(extra: Record<string, Fixture> = {}, me = meAs(P["sofia.marchetti"]!)) {
  return baseRoutes(me, { "/api/inbox": env(inbox()), "/api/notifications/read": { ok: true }, ...extra });
}

describe("InboxPage", () => {
  it("shows tab counts and sorts approvals by SLA, breached first", async () => {
    stubFetch(routes());
    renderWithApp(<InboxPage />, { route: "/inbox", path: "/inbox" });
    const rows = await screen.findAllByTestId("inbox-row");
    expect(rows.map((r) => r.getAttribute("data-request-id"))).toEqual(["XFER-10061", "XFER-10060"]);
    expect(rows[0]).toHaveAttribute("data-sla", "breached");
    expect(within(rows[0]!).getByTestId("assigned-via")).toHaveAttribute("data-via", "delegate_ooo");
    expect(screen.getByTestId("inbox-count-approvals")).toHaveTextContent("2");
    expect(screen.getByTestId("inbox-count-info")).toHaveTextContent("0");
    expect(screen.getByTestId("inbox-count-mentions")).toHaveTextContent("1");
    expect(screen.getByText("1 breached")).toBeInTheDocument();
    expect(screen.getByTestId("acting-as")).toHaveTextContent("Sofia Marchetti");
  });

  it("quick approve confirms and posts with expected_version = request.version", async () => {
    const { fn } = stubFetch(routes({ "/api/requests/XFER-10061/actions": detail({ request_id: "XFER-10061", version: 6, column: "TRADE", current_stage: "TRADE" }) }));
    renderWithApp(<InboxPage />, { route: "/inbox", path: "/inbox" });
    const rows = await screen.findAllByTestId("inbox-row");
    const user = userEvent.setup();
    await user.click(within(rows[0]!).getByTestId("quick-approve"));
    const dialog = await screen.findByTestId("action-dialog");
    await user.click(within(dialog).getByTestId("action-confirm"));
    await waitFor(() => expect(callsTo(fn, "POST", "/api/requests/XFER-10061/actions")).toHaveLength(1));
    const call = callsTo(fn, "POST", "/api/requests/XFER-10061/actions")[0]!;
    expect(bodyOf(call)).toEqual({ action: "approve", expected_version: 5 });
    expect(headerOf(call, "Idempotency-Key")).toBeTruthy();
    expect(await screen.findByText(/XFER-10061: Approved Finance/)).toBeInTheDocument();
    await waitFor(() => expect(callsTo(fn, "GET", "/api/inbox").length).toBeGreaterThan(1));
  });

  it("mentions tab lists notifications; opening one marks it read and opens the drawer", async () => {
    const { fn } = stubFetch(routes());
    renderWithApp(<InboxPage />, { route: "/inbox", path: "/inbox" });
    await screen.findAllByTestId("inbox-row");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("inbox-tab-mentions"));
    const row = await screen.findByTestId("mention-row");
    expect(row).toHaveAttribute("data-unread", "true");
    expect(row).toHaveTextContent("Ethan Brooks mentioned you");
    await user.click(within(row).getByRole("button"));
    await waitFor(() => expect(callsTo(fn, "POST", "/api/notifications/read")).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", "/api/notifications/read")[0]!)).toEqual({ ids: [900] });
    expect(await screen.findByTestId("request-drawer")).toBeInTheDocument();
  });

  it("clicking a row opens the request drawer", async () => {
    stubFetch(routes({ "/api/requests/XFER-10061": env(detail({ request_id: "XFER-10061", title: "Breached approval" })) }));
    renderWithApp(<InboxPage />, { route: "/inbox", path: "/inbox" });
    const rows = await screen.findAllByTestId("inbox-row");
    await userEvent.setup().click(within(rows[0]!).getByRole("button", { name: /Open XFER-10061/ }));
    expect(await screen.findByTestId("request-title")).toHaveTextContent("Breached approval");
  });

  it("an empty inbox names the acting persona and suggests one with a queue", async () => {
    const queue = [
      summary({ request_id: "XFER-1", current_assignee: { email: P["sofia.marchetti"]!.email, display_name: "Sofia Marchetti" }, current_stage: "FINANCE", sla_state: "ok" }),
      summary({ request_id: "XFER-2", current_assignee: { email: P["sofia.marchetti"]!.email, display_name: "Sofia Marchetti" }, current_stage: "FINANCE", sla_state: "warning" }),
      summary({ request_id: "XFER-3", current_assignee: { email: P["james.oconnor"]!.email, display_name: "James O'Connor" }, current_stage: "TRADE", sla_state: "ok" }),
      summary({ request_id: "XFER-4", current_assignee: { email: P["james.oconnor"]!.email, display_name: "James O'Connor" }, current_stage: "FINANCE", sla_state: "paused" }),
    ];
    const { fn } = stubFetch(routes({
      "/api/inbox": env({ approvals: [], info_requests: [], mentions: [], counts: { approvals: 0, info_requests: 0, mentions: 0, breached: 0 } }),
      "/api/requests?": env(queue),
    }, meAs(P["ethan.brooks"]!)));
    renderWithApp(<InboxPage />, { route: "/inbox", path: "/inbox" });
    expect(await screen.findByText("Nothing is waiting for Ethan Brooks")).toBeInTheDocument();
    expect(await screen.findByTestId("persona-suggestion")).toHaveTextContent("Act as Sofia Marchetti to see a Finance queue (2 waiting).");
    const user = userEvent.setup();
    await user.click(screen.getByTestId("act-as-suggestion"));
    // the switch re-reads /me as the suggested persona (the stub keeps answering as Ethan, so AppState drops it again)
    await waitFor(() => expect(callsTo(fn, "GET", "/api/me").some((c) => headerOf(c, "X-EIT-Act-As") === P["sofia.marchetti"]!.email)).toBe(true));
    await user.click(screen.getByTestId("inbox-tab-info"));
    expect(await screen.findByText("No questions waiting for Ethan Brooks")).toBeInTheDocument();
    await user.click(screen.getByTestId("inbox-tab-mentions"));
    expect(await screen.findByText("No mentions for Ethan Brooks")).toBeInTheDocument();
  });

  it("a synthetic inbox shows the amber pill; a malformed payload does not crash", async () => {
    stubFetch(routes({ "/api/inbox": env({ approvals: [{ request: {} }, { nonsense: true }], mentions: "x" }, "synthetic", "store down") }));
    renderWithApp(<InboxPage />, { route: "/inbox", path: "/inbox" });
    expect(await screen.findByTestId("source-pill")).toHaveAttribute("data-source", "synthetic");
    expect(await screen.findByText(/Nothing is waiting for/)).toBeInTheDocument();
  });
});
