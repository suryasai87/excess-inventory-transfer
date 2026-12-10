import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { env, renderWithApp, stubFetch } from "../../test/render";
import { baseRoutes, bodyOf, callsTo, detail, headerOf, meAs, P, ref } from "./__tests__/fixtures";
import { RequestDrawer } from "./RequestDrawer";

const ID = "XFER-10042";

async function openDrawer(routes = baseRoutes(), onClose = vi.fn()) {
  const s = stubFetch(routes);
  renderWithApp(<RequestDrawer requestId={ID} onClose={onClose} />);
  await screen.findByTestId("request-title");
  return { ...s, onClose };
}

describe("RequestDrawer", () => {
  it("renders the header, approval stepper and threads", async () => {
    await openDrawer();
    expect(screen.getByTestId("request-title")).toHaveTextContent("Cemented Knee System");
    expect(screen.getByRole("dialog", { name: `Transfer request ${ID}` })).toBeInTheDocument();
    const stepper = screen.getByTestId("approval-stepper");
    const nodes = within(stepper).getAllByTestId("stepper-node");
    expect(nodes.map((n) => n.getAttribute("data-node"))).toEqual(["DRAFT", "FINANCE", "TRADE", "IBP", "SAP", "RECEIVED"]);
    expect(nodes[1]).toHaveAttribute("data-state", "current");
    const finance = within(stepper).getAllByTestId("stage-row").find((r) => r.getAttribute("data-stage") === "FINANCE")!;
    expect(within(finance).getByTestId("assigned-via")).toHaveAttribute("data-via", "delegate_ooo");
    expect(within(finance).getByText("OOO delegate")).toBeInTheDocument();
    expect(within(finance).getByTestId("rule-id")).toHaveTextContent("RR-FIN-002");
    expect(within(finance).getByText(/rule owner:/)).toHaveTextContent("Lukas Brenner");
    const threads = screen.getAllByTestId("thread");
    expect(threads).toHaveLength(2);
    const question = threads.find((t) => t.getAttribute("data-kind") === "QUESTION")!;
    expect(within(question).getByTestId("kind-badge")).toHaveTextContent("QUESTION");
    expect(within(question).getAllByTestId("comment")).toHaveLength(2);
    expect(within(question).getByTestId("mention")).toHaveTextContent("@Ethan Brooks");
    // presence: both viewers, self marked
    await waitFor(() => expect(screen.getByTestId("viewers")).toHaveTextContent("Also viewing"));
  });

  it("shows only the actions the server allows", async () => {
    await openDrawer();
    expect(screen.getByTestId("action-approve")).toHaveTextContent("Approve Finance");
    for (const a of ["reject", "request_info", "reroute", "nudge"]) expect(screen.getByTestId(`action-${a}`)).toBeInTheDocument();
    for (const a of ["submit", "send_to_sap", "goods_issue", "goods_receipt", "provide_info", "cancel", "assign_wave"]) expect(screen.queryByTestId(`action-${a}`)).toBeNull();
  });

  it("approve posts the action with expected_version and an Idempotency-Key, then renders the returned detail", async () => {
    const after = detail({
      version: 8, column: "TRADE", current_stage: "TRADE", current_assignee: ref(P["james.oconnor"]!),
      steps: detail().steps.map((s) => (s.stage === "FINANCE" ? { ...s, status: "APPROVED", decided_at: "2026-12-07T11:00:00Z", decided_by: P["sofia.marchetti"]!.email, decision_note: "Margin fine" } : s.stage === "TRADE" ? { ...s, status: "PENDING", sla_state: "ok" } : s)),
      allowed_actions: [],
    });
    const { fn } = await openDrawer(baseRoutes(undefined, { [`/api/requests/${ID}/actions`]: after }));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("action-approve"));
    const dialog = await screen.findByTestId("action-dialog");
    expect(within(dialog).getByRole("heading", { name: /Approve Finance/ })).toBeInTheDocument();
    await user.type(within(dialog).getByTestId("action-note"), "Margin fine");
    await user.click(within(dialog).getByTestId("action-confirm"));
    await waitFor(() => expect(callsTo(fn, "POST", `/api/requests/${ID}/actions`)).toHaveLength(1));
    const call = callsTo(fn, "POST", `/api/requests/${ID}/actions`)[0]!;
    expect(bodyOf(call)).toEqual({ action: "approve", expected_version: 7, note: "Margin fine" });
    expect(headerOf(call, "Idempotency-Key")).toMatch(/.{8,}/);
    expect(await screen.findByTestId("action-notice")).toHaveTextContent("Approved Finance — now with James O'Connor (Trade)");
    const finance = screen.getAllByTestId("stage-row").find((r) => r.getAttribute("data-stage") === "FINANCE")!;
    expect(finance).toHaveAttribute("data-status", "APPROVED");
    expect(within(finance).getByText(/Margin fine/)).toBeInTheDocument();
    expect(screen.queryByTestId("action-approve")).toBeNull();
  });

  it("409 version_conflict closes the dialog, reloads and says someone else updated it", async () => {
    const { fn } = await openDrawer(baseRoutes(undefined, { [`/api/requests/${ID}/actions`]: { __status: 409, __body: { detail: "stale", code: "version_conflict" } } }));
    const user = userEvent.setup();
    const before = callsTo(fn, "GET", `/api/requests/${ID}`).filter(([u]) => String(u) === `/api/requests/${ID}`).length;
    await user.click(screen.getByTestId("action-approve"));
    await user.click(within(await screen.findByTestId("action-dialog")).getByTestId("action-confirm"));
    expect(await screen.findByTestId("action-notice")).toHaveTextContent(/updated by someone else/i);
    await waitFor(() => expect(callsTo(fn, "GET", `/api/requests/${ID}`).filter(([u]) => String(u) === `/api/requests/${ID}`).length).toBe(before + 1));
    await waitFor(() => expect(screen.queryByTestId("action-dialog")).toBeNull());
  });

  it("reject requires a reason and sends it", async () => {
    const { fn } = await openDrawer(baseRoutes(undefined, { [`/api/requests/${ID}/actions`]: detail({ status: "REJECTED", column: "CLOSED", version: 8, allowed_actions: [] }) }));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("action-reject"));
    const dialog = await screen.findByTestId("action-dialog");
    const confirm = within(dialog).getByTestId("action-confirm");
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByTestId("action-missing")).toHaveTextContent("A reason is required.");
    await user.type(within(dialog).getByTestId("action-reason"), "Not registered in the destination");
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(callsTo(fn, "POST", `/api/requests/${ID}/actions`)).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", `/api/requests/${ID}/actions`)[0]!)).toMatchObject({ action: "reject", expected_version: 7, reason: "Not registered in the destination" });
  });

  it("403 explains who you are acting as; the same key is reused on retry", async () => {
    const { fn } = await openDrawer(baseRoutes(undefined, { [`/api/requests/${ID}/actions`]: { __status: 403, __body: { detail: "Only the assignee may approve", code: "forbidden" } } }));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("action-nudge"));
    const dialog = await screen.findByTestId("action-dialog");
    await user.click(within(dialog).getByTestId("action-confirm"));
    expect(await within(dialog).findByTestId("action-error")).toHaveTextContent("You can't do this as Sofia Marchetti");
    await user.click(within(dialog).getByTestId("action-confirm"));
    await waitFor(() => expect(callsTo(fn, "POST", `/api/requests/${ID}/actions`)).toHaveLength(2));
    const [a, b] = callsTo(fn, "POST", `/api/requests/${ID}/actions`);
    expect(headerOf(a!, "Idempotency-Key")).toBe(headerOf(b!, "Idempotency-Key"));
  });

  it("503 shows the read-only banner", async () => {
    await openDrawer(baseRoutes(undefined, { [`/api/requests/${ID}/actions`]: { __status: 503, __body: { detail: "Lakebase is not reachable", code: "store_unavailable" } } }));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("action-nudge"));
    await user.click(within(await screen.findByTestId("action-dialog")).getByTestId("action-confirm"));
    expect(await screen.findByTestId("readonly-banner")).toHaveTextContent(/unavailable/i);
  });

  it("reroute offers same-function people and posts to_email + reason_code", async () => {
    const { fn } = await openDrawer(baseRoutes(undefined, { [`/api/requests/${ID}/actions`]: detail({ version: 8 }) }));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("action-reroute"));
    const dialog = await screen.findByTestId("action-dialog");
    const to = within(dialog).getByTestId("reroute-to") as HTMLSelectElement;
    const options = Array.from(to.options).map((o) => o.value).filter(Boolean);
    expect(options).toContain(P["dana.whitfield"]!.email);
    expect(options).not.toContain(P["james.oconnor"]!.email); // Trade, not Finance
    expect(options).not.toContain(P["sofia.marchetti"]!.email); // current assignee
    await user.selectOptions(to, P["dana.whitfield"]!.email);
    await user.selectOptions(within(dialog).getByTestId("reroute-reason-code"), "WRONG_REGION");
    await user.click(within(dialog).getByTestId("action-confirm"));
    await waitFor(() => expect(callsTo(fn, "POST", `/api/requests/${ID}/actions`)).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", `/api/requests/${ID}/actions`)[0]!)).toMatchObject({ action: "reroute", to_email: P["dana.whitfield"]!.email, reason_code: "WRONG_REGION" });
  });

  it("an override approval (coordinator acting for the assignee) needs a reason", async () => {
    const { fn } = await openDrawer(baseRoutes(meAs(P["sam.okafor"]!, { can_coordinate: true }), { [`/api/requests/${ID}/actions`]: detail({ version: 8 }) }));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("action-approve"));
    const dialog = await screen.findByTestId("action-dialog");
    expect(within(dialog).getByTestId("override-note")).toHaveTextContent("on behalf of Sofia Marchetti");
    expect(within(dialog).getByTestId("action-confirm")).toBeDisabled();
    await user.type(within(dialog).getByTestId("action-reason"), "Confirmed by phone");
    await user.click(within(dialog).getByTestId("action-confirm"));
    await waitFor(() => expect(callsTo(fn, "POST", `/api/requests/${ID}/actions`)).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", `/api/requests/${ID}/actions`)[0]!)).toMatchObject({ action: "approve", reason: "Confirmed by phone" });
  });

  it("context brief renders safe markdown labelled with the model", async () => {
    await openDrawer();
    const user = userEvent.setup();
    await user.click(screen.getByTestId("brief-button"));
    expect(await screen.findByTestId("brief-label")).toHaveTextContent("AI brief (databricks-claude-sonnet-5)");
    const md = screen.getByTestId("markdown");
    expect(within(md).getByText("120 units").tagName).toBe("STRONG");
    expect(within(md).getByText("ORT-KN-1042").tagName).toBe("CODE");
    expect(within(md).getByRole("heading", { name: "Risks" })).toBeInTheDocument();
  });

  it("tabs show details, routing (with a re-run preview), activity and SAP", async () => {
    const { fn } = await openDrawer();
    const user = userEvent.setup();
    await user.click(screen.getByTestId("tab-details"));
    expect(screen.getByTestId("details-panel")).toHaveTextContent("Write-off avoided");
    await user.click(screen.getByTestId("tab-routing"));
    expect(screen.getByTestId("reroutes")).toHaveTextContent("auto-corrected by engine");
    await user.click(screen.getByTestId("rerun-preview"));
    await waitFor(() => expect(callsTo(fn, "POST", "/api/routing/preview")).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", "/api/routing/preview")[0]!)).toEqual({ franchise: "Orthopaedics", source_region: "EMEA", dest_region: "NA", value_usd: 384000 });
    const compare = await screen.findAllByTestId("routing-compare");
    expect(compare[0]).toHaveTextContent("Same as the current assignee");
    await user.click(screen.getByTestId("tab-activity"));
    expect(screen.getAllByTestId("activity-event")).toHaveLength(2);
    await user.click(screen.getByTestId("tab-sap"));
    expect(screen.getByText("No stock transport order yet")).toBeInTheDocument();
  });

  it("SAP tab shows the simulated STO", async () => {
    await openDrawer(baseRoutes(undefined, {
      [`/api/requests/${ID}`]: env(detail({ status: "IN_TRANSIT", column: "EXECUTION", current_stage: null, allowed_actions: ["goods_receipt"],
        sap_order: { sto_number: "4500012345", doc_type: "UB", supplying_plant: "NL-VNL", receiving_plant: "US-MEM", sku: "ORT-KN-1042", quantity: 120, status: "GOODS_ISSUED", created_by: P["sam.okafor"]!.email, created_at: "2026-12-07T10:00:00Z", goods_issued_at: "2026-12-08T10:00:00Z", goods_received_at: null, simulated: true } })),
    }));
    const user = userEvent.setup();
    expect(screen.getByTestId("action-goods_receipt")).toBeInTheDocument();
    await user.click(screen.getByTestId("tab-sap"));
    expect(screen.getByTestId("sto-number")).toHaveTextContent("4500012345");
    expect(screen.getAllByTestId("sap-simulated").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("sap-step").map((s) => s.getAttribute("data-done"))).toEqual(["true", "true", "false"]);
  });

  it("Esc closes the drawer", async () => {
    const { onClose } = await openDrawer();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a minimal payload does not crash", async () => {
    stubFetch(baseRoutes(undefined, { [`/api/requests/${ID}`]: env({ request_id: ID, title: "Bare request" }) }));
    renderWithApp(<RequestDrawer requestId={ID} onClose={() => {}} />);
    expect(await screen.findByTestId("request-title")).toHaveTextContent("Bare request");
    expect(screen.getByTestId("approval-stepper")).toBeInTheDocument();
    expect(screen.getByTestId("no-actions")).toBeInTheDocument();
    const user = userEvent.setup();
    for (const t of ["details", "routing", "activity", "sap", "conversation"]) await user.click(screen.getByTestId(`tab-${t}`));
    expect(screen.getByTestId("conversation")).toBeInTheDocument();
  });

  it("404 shows not found instead of crashing", async () => {
    stubFetch(baseRoutes(undefined, { [`/api/requests/${ID}`]: { __status: 404, __body: { detail: "not found", code: "not_found" } } }));
    renderWithApp(<RequestDrawer requestId={ID} onClose={() => {}} />);
    expect(await screen.findByText(`Request ${ID} not found`)).toBeInTheDocument();
  });
});
