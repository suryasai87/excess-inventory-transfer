import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Baseline, PlatformResources } from "../../lib/types";
import { env, renderWithApp, stubFetch } from "../../test/render";
import { baseRoutes } from "../command-center/testFixtures";
import { aggregateCauses } from "./BaselineSection";
import HowItWorks from "./HowItWorks";

const BASELINE: Baseline = {
  monthly: [
    { month: "2025-06-01", requests: 44, avg_cycle_days: 9.72, p90_cycle_days: 11.9, avg_finance_days: 3.82, avg_trade_days: 3.17, avg_ibp_days: 1.99, misroute_rate: 0.2727, misroute_delay_days: 38.35, expired_value_usd: 385761.66 },
    { month: "2025-07-01", requests: 44, avg_cycle_days: 8.96, p90_cycle_days: 10.85, avg_finance_days: 2.93, avg_trade_days: 3.05, avg_ibp_days: 2.28, misroute_rate: 0.2273, misroute_delay_days: 32.56, expired_value_usd: 49136.93 },
  ],
  causes: [
    { stage: "FINANCE", cause: "WRONG_FRANCHISE_OWNER", misroutes: 38, share: 0.1863, avg_delay_days: 3.22 },
    { stage: "IBP", cause: "WRONG_FRANCHISE_OWNER", misroutes: 26, share: 0.1275, avg_delay_days: 3.25 },
    { stage: "FINANCE", cause: "APPROVER_CHANGED_ROLE", misroutes: 29, share: 0.1422, avg_delay_days: 3.04 },
    { stage: "FINANCE", cause: "OUT_OF_OFFICE", misroutes: 25, share: 0.1225, avg_delay_days: 3.11 },
    { stage: "FINANCE", cause: "VALUE_THRESHOLD", misroutes: 19, share: 0.0931, avg_delay_days: 3.26 },
  ],
  summary: { requests: 792, avg_cycle_days: 9.14, p90_cycle_days: 11.9, misroute_rate: 0.2451, misroute_delay_days: 640.5, expired_value_usd: 1234567 },
};

const RESOURCES: PlatformResources = {
  groups: [
    { title: "Lakebase", items: [
      { label: "Project", value: "excess-inventory-transfer", url: "https://example.cloud.databricks.com/lakebase/projects/excess-inventory-transfer" },
      { label: "App schema", value: "eit", url: null },
    ] },
    { title: "Unity Catalog", items: [{ label: "Gold", value: "main.excess_inventory", url: "https://example.cloud.databricks.com/explore/data/main/excess_inventory" }] },
  ],
};

const routes = (over: Record<string, unknown> = {}) => ({
  ...baseRoutes(), "/api/baseline": env(BASELINE), "/api/platform/resources": RESOURCES, ...over,
});

describe("How It Works", () => {
  it("renders the three-lane animated flow with numbered steps", async () => {
    stubFetch(routes());
    renderWithApp(<HowItWorks />);
    expect(screen.getByTestId("flow-diagram")).toBeInTheDocument();
    expect(screen.getAllByTestId("flow-node")).toHaveLength(17);
    expect(screen.getAllByTestId("flow-band").map((b) => b.getAttribute("data-band"))).toEqual(["A", "B", "C"]);
    expect(screen.getAllByTestId("flow-step").map((s) => s.textContent)).toEqual(Array.from({ length: 17 }, (_, i) => String(i + 1)));
    expect(screen.getByText("Routing engine")).toBeInTheDocument();
    expect(screen.getByText("SAP S/4HANA · simulated")).toBeInTheDocument();
    expect(screen.getAllByTestId("flow-step-card")).toHaveLength(5);
    // reference stage checks feed the stage boxes once loaded
    expect(await screen.findByText("Inter-company margin, transfer price, P&L owner sign-off")).toBeInTheDocument();
  });

  it("spotlights a step group from the legend", async () => {
    stubFetch(routes());
    renderWithApp(<HowItWorks />);
    const cards = screen.getAllByTestId("flow-step-card");
    fireEvent.mouseEnter(cards[1]);
    const routing = document.querySelector('[data-node="routing"]')!;
    const bronze = document.querySelector('[data-node="bronze"]')!;
    expect(routing.getAttribute("data-lit")).toBe("true");
    expect(bronze.getAttribute("data-lit")).toBe("false");
    fireEvent.mouseLeave(cards[1]);
    expect(routing.getAttribute("data-lit")).toBeNull();
    fireEvent.click(cards[4]);
    expect(cards[4]).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector('[data-node="feed"]')!.getAttribute("data-lit")).toBe("true");
  });

  it("shows the legacy baseline numbers and maps every cause to its fix", async () => {
    stubFetch(routes());
    renderWithApp(<HowItWorks />);
    const avg = await screen.findByTestId("baseline-avg");
    expect(within(avg).getByTestId("kpi-value")).toHaveTextContent("9.1 d");
    expect(within(screen.getByTestId("baseline-p90")).getByTestId("kpi-value")).toHaveTextContent("11.9 d");
    expect(within(screen.getByTestId("baseline-misroute")).getByTestId("kpi-value")).toHaveTextContent("24.5%");
    expect(within(screen.getByTestId("baseline-expired")).getByTestId("kpi-value")).toHaveTextContent("$1.23M");
    expect(screen.getByText(/Why a transfer took 9\.1 d/)).toBeInTheDocument();

    const rows = screen.getAllByTestId("cause-row");
    expect(rows.map((r) => r.getAttribute("data-cause"))).toEqual(["WRONG_FRANCHISE_OWNER", "APPROVER_CHANGED_ROLE", "OUT_OF_OFFICE", "VALUE_THRESHOLD"]);
    const wrong = rows[0];
    expect(within(wrong).getByText("Wrong franchise owner")).toBeInTheDocument();
    expect(within(wrong).getByText("31%")).toBeInTheDocument(); // 0.1863 + 0.1275 folded per cause
    expect(within(wrong).getByText(/Franchise × region rules \+ routing preview/)).toBeInTheDocument();
    expect(within(rows[1]).getByText(/Inactive approver → backup \+ rule-fix insight/)).toBeInTheDocument();
    expect(within(rows[2]).getByText("Out-of-office delegate")).toBeInTheDocument();
    expect(within(rows[3]).getByText("Delegation-of-authority value rule")).toBeInTheDocument();
    expect(screen.getByTestId("collaboration-fix")).toHaveTextContent("Structured info requests that pause the SLA");
    expect(screen.getByTestId("stage-split")).toHaveTextContent("Finance");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "lakebase");
  });

  it("folds stage × cause rows per cause with a delay weighted by misroutes", () => {
    const rows = aggregateCauses(BASELINE.causes);
    expect(rows[0].cause).toBe("WRONG_FRANCHISE_OWNER");
    expect(rows[0].misroutes).toBe(64);
    expect(rows[0].stages).toEqual(["FINANCE", "IBP"]);
    expect(rows[0].avgDelayDays).toBeCloseTo((3.22 * 38 + 3.25 * 26) / 64, 5);
    expect(aggregateCauses(null)).toEqual([]);
  });

  it("Where it runs: links open in a new tab, plain values render as text", async () => {
    stubFetch(routes());
    renderWithApp(<HowItWorks />);
    const panel = await screen.findByTestId("where-it-runs");
    expect(panel).toHaveTextContent("opening one uses your own permissions");
    const links = within(panel).getAllByTestId("resource-link");
    expect(links).toHaveLength(2);
    for (const a of links) {
      expect(a).toHaveAttribute("target", "_blank");
      expect(a).toHaveAttribute("rel", "noreferrer");
    }
    expect(within(panel).getByTestId("resource-value")).toHaveTextContent("eit");
  });

  it("Where it runs renders nothing when empty", async () => {
    const { calls } = stubFetch(routes({ "/api/platform/resources": { groups: [] } }));
    renderWithApp(<HowItWorks />);
    await waitFor(() => expect(calls.some((c) => c.includes("/api/platform/resources"))).toBe(true));
    await screen.findByTestId("baseline");
    expect(screen.queryByTestId("where-it-runs")).toBeNull();
  });

  it("Where it runs renders nothing when the call fails, and the page still renders", async () => {
    stubFetch(routes({ "/api/platform/resources": { __status: 500 } }));
    renderWithApp(<HowItWorks />);
    await screen.findByTestId("baseline");
    expect(screen.queryByTestId("where-it-runs")).toBeNull();
    expect(screen.getByTestId("flow-diagram")).toBeInTheDocument();
  });

  it("survives a minimal baseline payload and a failed baseline read", async () => {
    stubFetch(routes({ "/api/baseline": env({ monthly: [], causes: [], summary: {} }, "synthetic") }));
    const { unmount } = renderWithApp(<HowItWorks />);
    expect(await screen.findByText("No misroute causes recorded")).toBeInTheDocument();
    expect(screen.getByText(/Why transfers took so long/)).toBeInTheDocument();
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "synthetic");
    unmount();

    stubFetch(routes({ "/api/baseline": { __reject: true } }));
    renderWithApp(<HowItWorks />);
    expect(await screen.findByText("The legacy baseline could not load")).toBeInTheDocument();
    expect(screen.getByTestId("flow-diagram")).toBeInTheDocument();
  });
});
