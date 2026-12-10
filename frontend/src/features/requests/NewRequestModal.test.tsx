import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { env, renderWithApp, stubFetch } from "../../test/render";
import { baseRoutes, bodyOf, callsTo, detail, headerOf, meAs, OPPORTUNITY, P } from "./__tests__/fixtures";
import { NewRequestModal } from "./NewRequestModal";

const created = detail({ request_id: "XFER-10100", status: "IN_REVIEW", version: 1 });

describe("NewRequestModal", () => {
  it("prefills from the opportunity, pro-rates value live, previews routing and submits", async () => {
    const { fn } = stubFetch(baseRoutes(meAs(P["ethan.brooks"]!), { "/api/requests": created }));
    const onCreated = vi.fn();
    const onClose = vi.fn();
    renderWithApp(<NewRequestModal open opportunity={OPPORTUNITY} onClose={onClose} onCreated={onCreated} />);
    const modal = await screen.findByTestId("new-request-modal");
    expect(within(modal).getByTestId("nr-title")).toHaveValue("Delivery Microcatheter Size 5 · US-MEM → GB-MKY");
    expect(within(modal).getByTestId("nr-quantity")).toHaveValue(157);
    expect(within(modal).getByTestId("nr-justification")).toHaveValue(OPPORTUNITY.rationale);
    expect(within(modal).getByTestId("nr-priority")).toHaveValue("HIGH"); // 5 months to expiry
    expect(within(modal).getByTestId("econ-value")).toHaveTextContent("$831.2k");

    // routing preview for the full quantity
    await waitFor(() => expect(callsTo(fn, "POST", "/api/routing/preview").length).toBeGreaterThan(0));
    expect(bodyOf(callsTo(fn, "POST", "/api/routing/preview").at(-1)!)).toEqual({ franchise: "Neurovascular", source_region: "NA", dest_region: "EMEA", value_usd: 831189.4 });
    expect(await within(modal).findAllByTestId("routing-decision")).toHaveLength(3);
    expect(within(modal).getAllByTestId("assigned-via")[0]).toHaveAttribute("data-via", "delegate_ooo");

    const user = userEvent.setup();
    const qty = within(modal).getByTestId("nr-quantity");
    await user.clear(qty);
    await user.type(qty, "100");
    expect(within(modal).getByTestId("econ-value")).toHaveTextContent("$529.4k");
    await waitFor(() => {
      const last = bodyOf(callsTo(fn, "POST", "/api/routing/preview").at(-1)!);
      expect(last.value_usd).toBeCloseTo(831189.4 * 100 / 157, 1);
    });

    // over the transferable units → blocked
    await user.clear(qty);
    await user.type(qty, "999");
    expect(within(modal).getByTestId("submit-request")).toBeDisabled();
    expect(within(modal).getByTestId("create-missing")).toHaveTextContent("from 1 to 157");
    await user.clear(qty);
    await user.type(qty, "100");

    await user.selectOptions(within(modal).getByTestId("nr-wave"), "W-2026-24");
    await user.click(within(modal).getByTestId("submit-request"));
    await waitFor(() => expect(callsTo(fn, "POST", "/api/requests")).toHaveLength(1));
    const call = callsTo(fn, "POST", "/api/requests")[0]!;
    expect(bodyOf(call)).toEqual({
      opportunity_id: "OPP-0001", quantity: 100, title: "Delivery Microcatheter Size 5 · US-MEM → GB-MKY", justification: OPPORTUNITY.rationale,
      priority: "HIGH", wave_id: "W-2026-24", submit: true,
    });
    expect(headerOf(call, "Idempotency-Key")).toBeTruthy();
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated.mock.calls[0]![0].request_id).toBe("XFER-10100");
    expect(onClose).toHaveBeenCalled();
  });

  it("Save draft sends submit:false", async () => {
    const { fn } = stubFetch(baseRoutes(meAs(P["ethan.brooks"]!), { "/api/requests": created }));
    renderWithApp(<NewRequestModal open opportunity={OPPORTUNITY} onClose={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId("save-draft"));
    await waitFor(() => expect(callsTo(fn, "POST", "/api/requests")).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", "/api/requests")[0]!)).toMatchObject({ opportunity_id: "OPP-0001", quantity: 157, submit: false });
  });

  it("409 duplicate links to the existing request", async () => {
    stubFetch(baseRoutes(meAs(P["ethan.brooks"]!), { "/api/requests": { __status: 409, __body: { detail: "OPP-0001 already has a live request XFER-10007", code: "duplicate" } } }));
    renderWithApp(<NewRequestModal open opportunity={OPPORTUNITY} onClose={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId("submit-request"));
    const link = await screen.findByTestId("duplicate-link");
    expect(link).toHaveTextContent("Open XFER-10007");
    expect(link).toHaveAttribute("href", "/requests/XFER-10007");
  });

  it("manual: SKU lookup fills the franchise, sites drive the preview, body carries sku + locations", async () => {
    const excess = { rows: [{ position_id: "P1", location_id: "US-MEM", location_name: "Memphis", region: "NA", sku: "ORT-KN-1042", product_name: "Cemented Knee System Size 4",
      franchise: "Orthopaedics", product_family: "Knee", on_hand_units: 500, monthly_demand_units: 20, days_of_supply: 750, target_dos_days: 60, excess_units: 400,
      excess_value_usd: 1_280_000, months_to_expiry: 8, risk_bucket: "OVERSTOCK", as_of: "2026-12-07" }], totals: { positions: 1, excess_value_usd: 1_280_000, expiry_risk_value_usd: 0 } };
    const { fn } = stubFetch(baseRoutes(meAs(P["ethan.brooks"]!), { "/api/excess": env(excess), "/api/requests": created }));
    renderWithApp(<NewRequestModal open onClose={() => {}} />);
    const modal = await screen.findByTestId("new-request-modal");
    const user = userEvent.setup();
    await user.type(within(modal).getByTestId("nr-sku"), "ORT-KN-1042");
    await waitFor(() => expect(within(modal).getByTestId("nr-franchise")).toHaveValue("Orthopaedics"));
    await user.selectOptions(within(modal).getByTestId("nr-source"), "US-MEM");
    await user.selectOptions(within(modal).getByTestId("nr-dest"), "NL-VNL");
    await user.type(within(modal).getByTestId("nr-quantity"), "50");
    await user.type(within(modal).getByTestId("nr-justification"), "Rebalance before the freeze");
    await waitFor(() => {
      const last = callsTo(fn, "POST", "/api/routing/preview").at(-1);
      expect(last && bodyOf(last)).toEqual({ franchise: "Orthopaedics", source_region: "NA", dest_region: "EMEA", value_usd: 160000 });
    });
    await user.click(within(modal).getByTestId("submit-request"));
    await waitFor(() => expect(callsTo(fn, "POST", "/api/requests")).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", "/api/requests")[0]!)).toEqual({
      sku: "ORT-KN-1042", source_location: "US-MEM", dest_location: "NL-VNL", quantity: 50, justification: "Rebalance before the freeze", priority: "MEDIUM", submit: true,
    });
  });

  it("renders nothing when closed and tolerates a minimal opportunity", async () => {
    stubFetch(baseRoutes());
    const { rerender } = renderWithApp(<NewRequestModal open={false} onClose={() => {}} />);
    expect(screen.queryByTestId("new-request-modal")).toBeNull();
    const minimal = { opportunity_id: "OPP-9", product_name: "Thing", transferable_units: 0 } as unknown as typeof OPPORTUNITY;
    rerender(<NewRequestModal open opportunity={minimal} onClose={() => {}} />);
    expect(await screen.findByTestId("new-request-modal")).toBeInTheDocument();
    expect(screen.getByTestId("submit-request")).toBeDisabled();
  });
});
