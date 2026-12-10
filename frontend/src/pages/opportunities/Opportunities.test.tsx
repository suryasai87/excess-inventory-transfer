import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { NewRequestModalProps } from "../../features/requests/NewRequestModal";
import type { ExcessPosition, Lane } from "../../lib/types";
import { env, renderWithApp, stubFetch } from "../../test/render";
import { baseRoutes, ME_COORDINATOR, opportunity } from "../command-center/testFixtures";
import type { ExcessData } from "./ExcessTab";
import type { OpportunityData } from "./MovesTab";
import Opportunities from "./Opportunities";

vi.mock("../../features/requests/NewRequestModal", async () => {
  const f = await import("../command-center/testFixtures");
  return {
    NewRequestModal: (p: NewRequestModalProps) => (p.open ? (
      <div role="dialog" data-testid="new-request-modal" data-opportunity={p.opportunity?.opportunity_id ?? ""}>
        <button type="button" onClick={() => p.onCreated?.(f.requestDetail(f.requestSummary({ request_id: "XFER-10088", opportunity_id: p.opportunity?.opportunity_id ?? null })))}>simulate created</button>
      </div>
    ) : null),
  };
});

const MOVES: OpportunityData = {
  rows: [
    opportunity(),
    opportunity({
      opportunity_id: "OPP-0034", sku: "ORT-KN-2001", product_name: "Knee Tray Set", franchise: "Orthopaedics", product_family: "Knee",
      source_location: "US-MEM", source_region: "NA", dest_location: "JP-OSA", dest_region: "APAC", months_to_expiry: 14.2,
      registered_in_dest: false, export_control: "5A992", score: 61, net_benefit_usd: 120000, request_id: "XFER-10034", request_status: "REJECTED",
    }),
  ],
  totals: { count: 2, value_usd: 1_662_378.8, net_benefit_usd: 750_872.75, write_off_avoided_usd: 1_329_903.04 },
};

function position(over: Partial<ExcessPosition> = {}): ExcessPosition {
  return {
    position_id: "US-MEM|NEU-FD-1081", location_id: "US-MEM", location_name: "Memphis Distribution Center", region: "NA", sku: "NEU-FD-1081",
    product_name: "Delivery Microcatheter Size 5", franchise: "Neurovascular", product_family: "Flow Diverters", on_hand_units: 1187,
    monthly_demand_units: 210.33, days_of_supply: 171.56, target_dos_days: 45, excess_units: 875, excess_value_usd: 4_632_425,
    months_to_expiry: 5, risk_bucket: "EXPIRY_RISK", as_of: "2026-12-07", ...over,
  };
}

const EXCESS: ExcessData = {
  rows: [position(), position({ position_id: "NL-VNL|ORT-KN-2001", location_id: "NL-VNL", location_name: "Venlo Distribution Center", region: "EMEA", sku: "ORT-KN-2001", product_name: "Knee Tray Set", franchise: "Orthopaedics", risk_bucket: "OVERSTOCK", months_to_expiry: 30, excess_value_usd: 900_000, target_dos_days: 60 })],
  totals: { positions: 2, excess_value_usd: 5_532_425, expiry_risk_value_usd: 4_632_425 },
};

const LANES: Lane[] = [
  { lane: "NA→EMEA", source_region: "NA", dest_region: "EMEA", opportunities: 27, value_usd: 6_780_623.89, net_benefit_usd: 3_025_693.97, lead_time_days: 12 },
  { lane: "NA→APAC", source_region: "NA", dest_region: "APAC", opportunities: 14, value_usd: 1_890_012.6, net_benefit_usd: 948_269.21, lead_time_days: 18 },
  { lane: "EMEA→NA", source_region: "EMEA", dest_region: "NA", opportunities: 6, value_usd: 700_000, net_benefit_usd: 210_000, lead_time_days: 12 },
];

const routes = (over: Record<string, unknown> = {}) => ({
  ...baseRoutes(ME_COORDINATOR),
  "/api/opportunities": env(MOVES, "warehouse"),
  "/api/excess": env(EXCESS),
  "/api/lanes": env(LANES),
  ...over,
});
const render = (route = "/opportunities") => renderWithApp(<Opportunities />, { route, path: "/opportunities" });
const oppCalls = (calls: string[]) => calls.filter((c) => c.startsWith("GET /api/opportunities"));

describe("Excess Inventory", () => {
  it("renders recommended moves with totals, flags, expiry and DOS-vs-target bars", async () => {
    stubFetch(routes());
    render();
    const rows = await screen.findAllByTestId("move-row");
    expect(rows).toHaveLength(2);
    expect(within(screen.getByTestId("moves-count")).getByTestId("kpi-value")).toHaveTextContent("2");
    expect(within(screen.getByTestId("moves-net")).getByTestId("kpi-value")).toHaveTextContent("$750.9k");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "warehouse");
    // OPP-0001 expires in 5 months → red; OPP-0034 is unregistered + export-controlled
    expect(within(rows[0]).getByTestId("expiry")).toHaveAttribute("data-red", "true");
    expect(within(rows[1]).getByTestId("expiry")).toHaveAttribute("data-red", "false");
    expect(within(rows[1]).getByTestId("flag-unregistered")).toBeInTheDocument();
    expect(within(rows[1]).getByTestId("flag-export")).toHaveAttribute("data-controlled", "true");
    expect(within(rows[0]).getByTestId("flag-export")).toHaveAttribute("data-controlled", "false");
    // the SKU target (45 d) comes from the excess positions
    await waitFor(() => expect(within(rows[0]).getAllByTestId("dos-target")).toHaveLength(2));
    fireEvent.focus(within(rows[1]).getByTestId("flag-unregistered"));
    expect(screen.getByRole("tooltip")).toHaveTextContent("not registered in the destination country");
  });

  it("builds the opportunities query from the filters", async () => {
    const { calls } = stubFetch(routes());
    render();
    await screen.findAllByTestId("move-row");
    expect(oppCalls(calls)[0]).toBe("GET /api/opportunities?limit=500");
    fireEvent.change(screen.getByLabelText("Franchise"), { target: { value: "Orthopaedics" } });
    await waitFor(() => expect(oppCalls(calls).some((c) => c.includes("franchise=Orthopaedics"))).toBe(true));
    fireEvent.change(screen.getByLabelText("Source region"), { target: { value: "NA" } });
    fireEvent.change(screen.getByLabelText("Destination region"), { target: { value: "EMEA" } });
    await waitFor(() => expect(oppCalls(calls).at(-1)).toBe("GET /api/opportunities?franchise=Orthopaedics&source_region=NA&dest_region=EMEA&limit=500"));
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "MEM" } });
    await waitFor(() => expect(oppCalls(calls).at(-1)).toContain("q=MEM"));
  });

  it("opens the request modal for a move without a request and reloads after creation", async () => {
    const { calls } = stubFetch(routes());
    render();
    const rows = await screen.findAllByTestId("move-row");
    fireEvent.click(within(rows[0]).getByTestId("create-request"));
    expect(await screen.findByTestId("new-request-modal")).toHaveAttribute("data-opportunity", "OPP-0001");
    const before = oppCalls(calls).length;
    fireEvent.click(screen.getByText("simulate created"));
    const banner = await screen.findByTestId("created-banner");
    expect(within(banner).getByRole("link", { name: "XFER-10088" })).toHaveAttribute("href", "/requests/XFER-10088");
    await waitFor(() => expect(oppCalls(calls).length).toBeGreaterThan(before));
    expect(screen.queryByTestId("new-request-modal")).toBeNull();
  });

  it("links a move that already has a live request instead of offering a new one", async () => {
    stubFetch(routes());
    render();
    const rows = await screen.findAllByTestId("move-row");
    const link = within(rows[1]).getByTestId("request-link");
    expect(link).toHaveAttribute("href", "/requests/XFER-10034");
    expect(within(rows[1]).getByTestId("status-chip")).toHaveTextContent("REJECTED");
    expect(within(rows[1]).queryByTestId("create-request")).toBeNull();
  });

  it("expands a row to show the rationale and cost breakdown", async () => {
    stubFetch(routes());
    render();
    const rows = await screen.findAllByTestId("move-row");
    fireEvent.click(within(rows[0]).getByTestId("expand-row"));
    expect(await screen.findByTestId("rationale")).toHaveTextContent("Memphis Distribution Center holds 172 days");
    expect(screen.getByTestId("move-detail")).toHaveTextContent("Freight (est.)");
  });

  it("filters excess positions by risk bucket", async () => {
    const { calls } = stubFetch(routes());
    render("/opportunities?tab=excess");
    expect(await screen.findByTestId("excess-table")).toBeInTheDocument();
    expect(within(screen.getByTestId("excess-expiry")).getByTestId("kpi-value")).toHaveTextContent("$4.63M");
    expect(screen.getAllByTestId("data-row")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Expiry risk" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("GET /api/excess?risk=EXPIRY_RISK"))).toBe(true));
    fireEvent.change(screen.getByLabelText("Region"), { target: { value: "EMEA" } });
    await waitFor(() => expect(calls.at(-1)).toBe("GET /api/excess?region=EMEA&risk=EXPIRY_RISK&limit=1000"));
  });

  it("shows lanes as a region heat grid and opens a lane's moves", async () => {
    const { calls } = stubFetch(routes());
    render("/opportunities?tab=lanes");
    const cells = await screen.findAllByTestId("lane-cell");
    expect(cells.map((c) => c.getAttribute("data-lane"))).toEqual(["NA-EMEA", "NA-APAC", "EMEA-NA"]);
    expect(screen.getAllByTestId("lane-card")[0]).toHaveTextContent("NA");
    fireEvent.click(cells[0]);
    await waitFor(() => expect(oppCalls(calls).at(-1)).toBe("GET /api/opportunities?source_region=NA&dest_region=EMEA&limit=500"));
    expect(screen.getByRole("tab", { name: /Recommended moves/ })).toHaveAttribute("aria-selected", "true");
  });

  it("survives minimal payloads on every tab", async () => {
    stubFetch(routes({ "/api/opportunities": env({ rows: [] }, "synthetic"), "/api/excess": env({ rows: [] }), "/api/lanes": env([]) }));
    const { unmount } = render();
    expect(await screen.findByText("No recommended moves match")).toBeInTheDocument();
    expect(within(screen.getByTestId("moves-count")).getByTestId("kpi-value")).toHaveTextContent("0");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "synthetic");
    fireEvent.click(screen.getByRole("tab", { name: /Excess positions/ }));
    expect(await screen.findByText("No excess positions match")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Lanes/ }));
    expect(await screen.findByText("No lanes with recommended moves")).toBeInTheDocument();
    unmount();

    stubFetch(routes({ "/api/opportunities": { __status: 500 } }));
    render();
    expect(await screen.findByText("Recommended moves could not load")).toBeInTheDocument();
  });
});
