import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LiveProvider } from "../../context/Live";
import type { NewRequestModalProps } from "../../features/requests/NewRequestModal";
import type { Overview } from "../../lib/types";
import { env, renderWithApp, stubFetch } from "../../test/render";
import CommandCenter from "./CommandCenter";
import { mergeEvents } from "./ActivityFeed";
import { activity, baseRoutes, ME_COORDINATOR, opportunity } from "./testFixtures";

// The modal belongs to the workflow track — a test double records how this page drives it.
vi.mock("../../features/requests/NewRequestModal", async () => {
  const f = await import("./testFixtures");
  return {
    NewRequestModal: (p: NewRequestModalProps) => (p.open ? (
      <div role="dialog" data-testid="new-request-modal" data-opportunity={p.opportunity?.opportunity_id ?? ""}>
        <button type="button" onClick={() => p.onCreated?.(f.requestDetail(f.requestSummary({ request_id: "XFER-10077", status: "DRAFT", column: "DRAFT", current_stage: null })))}>simulate created</button>
        <button type="button" onClick={p.onClose}>close modal</button>
      </div>
    ) : null),
  };
});

const OVERVIEW: Overview = {
  kpis: {
    open_requests: 30, in_review_value_usd: 4_200_000, ready_for_sap: 4, in_execution: 4, completed_30d: 5, avg_cycle_days_app: 2.6,
    legacy_avg_cycle_days: 9.1, sla_breaches: 1, info_requests_open: 1, auto_corrections: 3, manual_reroutes: 4, net_benefit_in_flight_usd: 3_100_000,
  },
  funnel: [
    { column: "DRAFT", label: "Draft", count: 4, value_usd: 500_000 },
    { column: "FINANCE", label: "Finance", count: 7, value_usd: 1_900_000 },
    { column: "TRADE", label: "Trade", count: 6, value_usd: 1_400_000 },
    { column: "IBP", label: "IBP", count: 5, value_usd: 900_000 },
    { column: "READY_FOR_SAP", label: "Ready for SAP", count: 4, value_usd: 800_000 },
    { column: "EXECUTION", label: "In SAP / transit", count: 4, value_usd: 700_000 },
    { column: "DONE", label: "Received", count: 5, value_usd: 1_000_000 },
  ],
  stage_aging: [
    { stage: "FINANCE", open: 7, avg_hours_in_stage: 31, breached: 1 },
    { stage: "TRADE", open: 6, avg_hours_in_stage: 22, breached: 0 },
    { stage: "IBP", open: 5, avg_hours_in_stage: 12, breached: 0 },
  ],
  cycle_trend: [
    { month: "2026-10-01", legacy_avg_days: 9.2, app_avg_days: null },
    { month: "2026-11-01", legacy_avg_days: 9.0, app_avg_days: 3.1 },
    { month: "2026-12-01", legacy_avg_days: null, app_avg_days: 2.6 },
  ],
  lanes: [
    { lane: "NA→EMEA", source_region: "NA", dest_region: "EMEA", opportunities: 27, value_usd: 6_780_623.89, net_benefit_usd: 3_025_693.97, lead_time_days: 12 },
    { lane: "NA→APAC", source_region: "NA", dest_region: "APAC", opportunities: 14, value_usd: 1_890_012.6, net_benefit_usd: 948_269.21, lead_time_days: 18 },
  ],
  recent_activity: [
    activity(5, { kind: "approve", summary: "approved Finance for XFER-10001" }),
    activity(4, { kind: "request_info", summary: "asked for the batch expiry dates", request_id: "XFER-10003" }),
  ],
  top_opportunities: [
    opportunity(),
    opportunity({ opportunity_id: "OPP-0002", sku: "CAR-MP-1042", product_name: "Mapping Patch Set", request_id: "XFER-10002", request_status: "IN_REVIEW" }),
  ],
};

const routes = (over: Record<string, unknown> = {}) => ({ ...baseRoutes(ME_COORDINATOR), "/api/overview": env(OVERVIEW), ...over });

describe("Command Center", () => {
  it("renders the KPI tiles from the overview", async () => {
    stubFetch(routes());
    renderWithApp(<CommandCenter />);
    const open = await screen.findByTestId("kpi-open");
    expect(within(open).getByTestId("kpi-value")).toHaveTextContent("30");
    expect(within(screen.getByTestId("kpi-in-review")).getByTestId("kpi-value")).toHaveTextContent("$4.20M");
    const cycle = screen.getByTestId("kpi-cycle");
    expect(within(cycle).getByTestId("kpi-value")).toHaveTextContent("2.6 d");
    const delta = within(cycle).getByTestId("kpi-delta");
    expect(delta).toHaveTextContent("-6.5");
    expect(delta).toHaveClass("text-success"); // shorter than legacy is good
    expect(cycle).toHaveTextContent("vs 9.1 d legacy");
    expect(screen.getByTestId("kpi-breaches")).toHaveClass("border-destructive/45");
    expect(within(screen.getByTestId("kpi-auto")).getByTestId("kpi-value")).toHaveTextContent("3");
    expect(screen.getByTestId("kpi-auto")).toHaveTextContent("4 manual reroutes");
    expect(within(screen.getByTestId("kpi-ready")).getByTestId("kpi-value")).toHaveTextContent("4");
    expect(within(screen.getByTestId("kpi-benefit")).getByTestId("kpi-value")).toHaveTextContent("$3.10M");
    expect(within(screen.getByTestId("kpi-info")).getByTestId("kpi-value")).toHaveTextContent("1");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "lakebase");
  });

  it("renders the funnel, stage aging, cycle trend and lane charts", async () => {
    stubFetch(routes());
    renderWithApp(<CommandCenter />);
    expect(await screen.findByTestId("funnel-chart")).toBeInTheDocument();
    expect(screen.getByTestId("cycle-trend-chart")).toBeInTheDocument();
    expect(screen.getByTestId("lane-value-chart")).toBeInTheDocument();
    const aging = screen.getAllByTestId("stage-aging-row");
    expect(aging.map((r) => r.getAttribute("data-stage"))).toEqual(["FINANCE", "TRADE", "IBP"]);
    expect(aging[0]).toHaveTextContent("31 h / 48 h");
    expect(aging[0]).toHaveTextContent("1 breached");
    for (const id of ["funnel-chart", "stage-aging-chart", "lane-value-chart", "cycle-trend-chart"]) {
      expect(screen.getByTestId(id).querySelector(".recharts-responsive-container")).not.toBeNull();
    }
  });

  it("shows the amber pill and disables request creation on a synthetic read", async () => {
    stubFetch(routes({ "/api/overview": env(OVERVIEW, "synthetic", "Lakebase unreachable") }));
    renderWithApp(<CommandCenter />);
    const pill = await screen.findByTestId("source-pill");
    expect(pill).toHaveAttribute("data-source", "synthetic");
    expect(pill.className).toContain("text-warning");
    expect(screen.getByRole("button", { name: /Create request/ })).toBeDisabled();
  });

  it("merges the overview history with live events, newest first", async () => {
    stubFetch(routes({ "/api/events": { cursor: 9, events: [activity(9, { kind: "reroute", summary: "rerouted IBP to Nina Patel", request_id: "XFER-10009" })], degraded_reason: null } }));
    renderWithApp(<LiveProvider pollMs={60_000}><CommandCenter /></LiveProvider>);
    await screen.findByTestId("activity-feed");
    await waitFor(() => expect(screen.getAllByTestId("activity-item")).toHaveLength(3));
    const items = screen.getAllByTestId("activity-item");
    expect(items.map((i) => i.getAttribute("data-event"))).toEqual(["9", "5", "4"]);
    expect(items[0]).toHaveTextContent("rerouted IBP to Nina Patel");
    expect(within(items[0]).getByRole("link", { name: "XFER-10009" })).toHaveAttribute("href", "/requests/XFER-10009");
  });

  it("de-duplicates feed events by id", () => {
    const merged = mergeEvents([activity(2), activity(1)], [activity(3), activity(2, { summary: "newer copy" })]);
    expect(merged.map((e) => e.event_id)).toEqual([3, 2, 1]);
    expect(mergeEvents(null, [])).toEqual([]);
  });

  it("opens the request modal from a top opportunity and links live requests", async () => {
    stubFetch(routes());
    renderWithApp(<CommandCenter />);
    const tops = await screen.findAllByTestId("top-opportunity");
    expect(within(tops[1]).getByTestId("request-link")).toHaveAttribute("href", "/requests/XFER-10002");
    expect(within(tops[1]).queryByRole("button", { name: /Create request/ })).toBeNull();
    fireEvent.click(within(tops[0]).getByRole("button", { name: /Create request/ }));
    const modal = await screen.findByTestId("new-request-modal");
    expect(modal).toHaveAttribute("data-opportunity", "OPP-0001");
    fireEvent.click(screen.getByText("simulate created"));
    const banner = await screen.findByTestId("created-banner");
    expect(within(banner).getByRole("link", { name: "XFER-10077" })).toHaveAttribute("href", "/requests/XFER-10077");
    expect(screen.queryByTestId("new-request-modal")).toBeNull();
  });

  it("survives a minimal overview payload", async () => {
    stubFetch(routes({ "/api/overview": env({ kpis: {} }) }));
    renderWithApp(<CommandCenter />);
    expect(await screen.findByTestId("command-center")).toBeInTheDocument();
    expect(within(screen.getByTestId("kpi-open")).getByTestId("kpi-value")).toHaveTextContent("—");
    expect(screen.getByText("No requests on the board yet")).toBeInTheDocument();
    expect(screen.getByText("No activity yet")).toBeInTheDocument();
    expect(screen.getByText("No recommended moves")).toBeInTheDocument();
  });

  it("shows an error state with retry when the overview cannot load", async () => {
    stubFetch(routes({ "/api/overview": { __reject: true } }));
    renderWithApp(<CommandCenter />);
    expect(await screen.findByText("The Command Center could not load")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
  });
});
