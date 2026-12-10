import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import fixture from "./__fixtures__/data-model.json";
import { mockRaster } from "./__fixtures__/raster";
import { toErModel } from "./adapter";
import { ErExplorer } from "./ErExplorer";

const model = toErModel(fixture);
const SLOW = { timeout: 8000 };
/** The React Flow canvas mounts per level; under a parallel run a multi-level walk needs more than the 5 s default. */
const CANVAS_TEST_MS = 20_000;
const PREFIX = "excess-inventory-transfer-data-model";

async function canvasAt(level: string) {
  await waitFor(() => expect(screen.getByTestId("erd-canvas")).toHaveAttribute("data-level", level), SLOW);
  return screen.getByTestId("erd-canvas");
}

/** A canvas node; waits because a level change cross-fades the old canvas out before the new nodes mount. */
const node = (id: string) => screen.findByTestId(id, {}, SLOW);

function setup() {
  render(<ErExplorer model={model} filePrefix={PREFIX} sourceSlot={<span data-testid="src">Lakebase</span>} />);
  return userEvent.setup();
}

describe("ErExplorer — zoom levels", { timeout: CANVAS_TEST_MS }, () => {
  it("switches between the four levels with the segmented control", async () => {
    const user = setup();
    let c = await canvasAt("architecture");
    expect(c).toHaveAttribute("data-arch", String(model.architecture.nodes.length));
    expect(await node("erd-arch-sap")).toHaveTextContent("SAP S/4HANA (ERP)");
    expect(await node("erd-arch-ibp")).toHaveTextContent("Demand planning (IBP)");
    expect(await node("erd-arch-rate_card")).toHaveTextContent("Logistics rate card");
    expect(await node("erd-arch-lb_app")).toHaveTextContent("Lakebase app schema");
    expect(screen.getByTestId("src")).toBeInTheDocument();
    expect(screen.getByTestId("erd-zoom-out")).toBeDisabled();

    await user.click(screen.getByRole("radio", { name: "Domains" }));
    c = await canvasAt("domain");
    expect(c).toHaveAttribute("data-domains", "8");
    expect(await node("erd-domain-inventory-opportunities")).toHaveTextContent("Inventory & opportunities");
    expect(await node("erd-domain-execution-sap")).toHaveTextContent("Execution (SAP)");
    for (const l of ["bronze", "silver", "gold", "lakebase_serving", "lakebase_app"]) expect(await node(`erd-lane-${l}`)).toBeInTheDocument();
    expect(screen.getAllByTestId("erd-logo-lakebase").length).toBeGreaterThan(0);
    expect(await node("erd-ext-sap")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Entities" }));
    c = await canvasAt("entity");
    expect(c).toHaveAttribute("data-tables", "34");
    const opp = (await node("erd-table-excess_inventory.gold_transfer_opportunity"));
    expect(opp).toHaveTextContent("Transfer opportunities");
    expect(opp).not.toHaveTextContent("rationale");
    expect(await node("erd-table-excess_inventory_serving.gold_transfer_opportunity")).toHaveTextContent("Transfer opportunities (synced)");

    await user.click(screen.getByRole("radio", { name: "Columns" }));
    c = await canvasAt("column");
    expect(within(await node("erd-table-excess_inventory.gold_transfer_opportunity")).getByText("rationale")).toBeInTheDocument();
    expect(screen.getByTestId("erd-edges")).toHaveAttribute("data-count", c.getAttribute("data-edges"));
    expect(screen.getByTestId("erd-legend")).toHaveTextContent("Logical foreign key");
  });

  it("clicking zooms in (layer → domains → entities → columns) and the breadcrumb / Zoom out go back up", async () => {
    setup();
    await canvasAt("architecture");
    fireEvent.click(await node("erd-arch-uc_gold"));
    await canvasAt("domain");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "gold");
    expect(screen.getByTestId("erd-breadcrumb")).toHaveTextContent("ArchitectureDomainsGold layer");

    fireEvent.click(await node("erd-domain-inventory-opportunities"));
    await canvasAt("entity");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "inventory-opportunities");
    expect(screen.getByTestId("erd-breadcrumb")).toHaveTextContent("Inventory & opportunities");
    expect(screen.getByTestId("erd-focus-summary")).toHaveTextContent("ranked cross-region transfer opportunities");

    fireEvent.click(await node("erd-table-excess_inventory.gold_excess_position"));
    await canvasAt("column");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "inventory-opportunities › excess_inventory.gold_excess_position");
    expect(screen.getByTestId("erd-breadcrumb")).toHaveTextContent("Excess positions");

    // breadcrumb: back to the domain's entities
    fireEvent.click(within(screen.getByTestId("erd-breadcrumb")).getByRole("button", { name: "Inventory & opportunities" }));
    await canvasAt("entity");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "inventory-opportunities");
    // Zoom out: entities → domains (the domain stays highlighted) → architecture
    fireEvent.click(screen.getByTestId("erd-zoom-out"));
    await canvasAt("domain");
    expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", "inventory-opportunities");
    fireEvent.click(within(screen.getByTestId("erd-breadcrumb")).getByRole("button", { name: "Domains" }));
    await waitFor(() => expect(screen.getByTestId("erd")).toHaveAttribute("data-focus", ""));
    fireEvent.click(screen.getByTestId("erd-zoom-out"));
    await canvasAt("architecture");
    fireEvent.click(screen.getByTestId("erd-fit"));
    expect(screen.getByTestId("erd-canvas")).toBeInTheDocument();
  });

  it("a table at the Columns level opens the drawer with columns, types, keys, comments and relationships", async () => {
    setup();
    await canvasAt("architecture");
    fireEvent.click(screen.getByRole("radio", { name: "Columns" }));
    await canvasAt("column");
    fireEvent.click(await node("erd-table-eit.approval_step"));
    const dialog = await screen.findByTestId("erd-table-drawer");
    const cols = within(dialog).getByRole("table", { name: "Columns of approval_step" });
    expect(cols).toHaveTextContent("assigned_via");
    expect(cols).toHaveTextContent("TIMESTAMPTZ");
    expect(cols).toHaveTextContent("FK → eit.transfer_request.request_id");
    expect(cols).toHaveTextContent("FK → eit.routing_rule.rule_id");
    expect(dialog).toHaveTextContent("step_id (declared)");
    expect(within(dialog).getByTestId("erd-drawer-relationships")).toHaveTextContent("routed by rule");
    // follow a relationship to the other table
    fireEvent.click(within(dialog).getAllByRole("button", { name: "transfer_request.request_id" })[0]);
    expect(await screen.findByRole("table", { name: "Columns of transfer_request" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("erd-table-drawer")).not.toBeInTheDocument());
  });

  it("an outside system opens its details (what the app reads, write-back, where it lands)", async () => {
    setup();
    await canvasAt("architecture");
    fireEvent.click(await node("erd-arch-sap"));
    const dialog = await screen.findByTestId("erd-arch-drawer");
    expect(dialog).toHaveTextContent("ERP system of record");
    expect(dialog).toHaveTextContent("Write-back");
    expect(dialog).toHaveTextContent("SIMULATED");
    expect(dialog).toHaveTextContent("excess_inventory.bronze_material_master");
    expect(await canvasAt("architecture")).toBeInTheDocument(); // details, not a zoom
  });
});

describe("ErExplorer — export", { timeout: CANVAS_TEST_MS }, () => {
  it("Export SVG and Download PNG save the current level", async () => {
    mockRaster();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const saved: { name: string; blob: Blob }[] = [];
    let last: Blob | null = null;
    Object.assign(URL, { createObjectURL: vi.fn((b: Blob) => { last = b; return "blob:x"; }), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push({ name: this.download, blob: last! }); });
    const user = setup();
    await canvasAt("architecture");
    await user.click(screen.getByRole("radio", { name: "Entities" }));
    await canvasAt("entity");

    await user.click(screen.getByTestId("erd-export-svg"));
    await waitFor(() => expect(screen.getByTestId("erd-export-status")).toHaveTextContent(`Downloaded ${PREFIX}-entities.svg`), SLOW);
    const svg = await saved[0].blob.text();
    expect(saved[0].name).toBe(`${PREFIX}-entities.svg`);
    for (const t of ["gold_transfer_opportunity", "routing_rule", "approval_step", "bronze_lane_cost", "sap_movement_order"]) expect(svg).toContain(t);

    await user.click(screen.getByTestId("erd-export-png"));
    await waitFor(() => expect(screen.getByTestId("erd-export-status")).toHaveTextContent(`Downloaded ${PREFIX}-entities.png`), SLOW);
    expect(saved[1].name).toBe(`${PREFIX}-entities.png`);
    expect(saved[1].blob.type).toBe("image/png");
  });

  it("a failing export says so and the explorer keeps working", async () => {
    vi.stubGlobal("Image", class { onerror: (() => void) | null = null; set src(_v: string) { setTimeout(() => this.onerror?.(), 0); } });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() });
    const user = setup();
    await canvasAt("architecture");
    await user.click(screen.getByTestId("erd-export-png"));
    await waitFor(() => expect(screen.getByTestId("erd-export-status")).toHaveTextContent("Export failed: The SVG could not be rasterised"), SLOW);
    expect(screen.getByTestId("erd-export-png")).not.toBeDisabled();
  });
});
