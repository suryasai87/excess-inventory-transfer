import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import fixture from "../../modules/datamodel/__fixtures__/data-model.json";
import { env, renderWithApp, stubFetch } from "../../test/render";
import DataModel from "./DataModel";

const SLOW = { timeout: 8000 };
/** The React Flow canvas mounts per level; under a parallel run a multi-level walk needs more than the 5 s default. */
const CANVAS_TEST_MS = 20_000;

describe("Data Model page", { timeout: CANVAS_TEST_MS }, () => {
  it("mounts the ER explorer and the per-domain table list from GET /api/data-model", async () => {
    const { calls } = stubFetch({ "/api/data-model": env(fixture) });
    renderWithApp(<DataModel />);
    await waitFor(() => expect(screen.getByTestId("erd-canvas")).toHaveAttribute("data-level", "architecture"), SLOW);
    expect(calls).toContain("GET /api/data-model");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "lakebase");
    expect(screen.getByTestId("er-counts")).toHaveTextContent("34 tables · 8 domains · 36 relationships");
    for (const l of ["Architecture", "Domains", "Entities", "Columns"]) expect(screen.getByRole("radio", { name: l })).toBeInTheDocument();
    expect(screen.getByTestId("erd-export-svg")).toBeInTheDocument();

    const list = screen.getByTestId("table-list");
    const network = within(list).getByTestId("domain-network-product");
    expect(network).toHaveTextContent("Network & product");
    const lane = within(network).getAllByTestId("table-row").find((r) => r.textContent?.includes("bronze_lane_cost"))!;
    expect(lane).toHaveTextContent("Bronze");
    expect(within(lane).getByTestId("column-count")).toHaveTextContent("5 cols");
    expect(lane).toHaveTextContent("Freight, duty and lead time assumptions");
    // the synced copy sits in the same domain as its gold original
    expect(within(list).getByTestId("domain-inventory-opportunities")).toHaveTextContent("Lakebase serving");
  });

  it("filters the list and opens the table drawer from a row", async () => {
    stubFetch({ "/api/data-model": env(fixture) });
    renderWithApp(<DataModel />);
    const list = await screen.findByTestId("table-list", {}, SLOW);
    fireEvent.change(within(list).getByRole("searchbox", { name: "Filter tables and columns" }), { target: { value: "delegate_email" } });
    const rows = within(list).getAllByTestId("table-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("person");
    fireEvent.click(rows[0]);
    const drawer = await screen.findByTestId("erd-table-drawer");
    expect(within(drawer).getByRole("table", { name: "Columns of person" })).toHaveTextContent("delegate_email");
    fireEvent.change(within(list).getByRole("searchbox", { name: "Filter tables and columns" }), { target: { value: "zzz-nothing" } });
    expect(within(list).getByTestId("empty-state")).toHaveTextContent("No table matches");
  });

  it("a synthetic envelope shows the amber source pill", async () => {
    stubFetch({ "/api/data-model": env(fixture, "synthetic", "Lakebase unreachable") });
    renderWithApp(<DataModel />);
    await screen.findByTestId("table-list", {}, SLOW);
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "synthetic");
  });

  it("a minimal payload (no domains, relationships, architecture) still draws and says what was derived", async () => {
    stubFetch({ "/api/data-model": { tables: [
      { name: "transfer_request", layer: "lakebase_app", columns: [{ name: "request_id", type: "TEXT" }, { name: "wave_id", type: "TEXT" }] },
      { name: "transfer_wave", layer: "lakebase_app", columns: [{ name: "wave_id", type: "TEXT" }] },
    ] } });
    renderWithApp(<DataModel />);
    await waitFor(() => expect(screen.getByTestId("erd-canvas")).toBeInTheDocument(), SLOW);
    expect(screen.getByTestId("erd-derived")).toHaveTextContent("domains (one per layer)");
    expect(screen.queryByTestId("source-pill")).not.toBeInTheDocument();
    expect(screen.getByTestId("table-list")).toHaveTextContent("Lakebase app schema · eit");
  });

  it("an empty payload shows an empty state and a network failure an error with retry — never a crash", async () => {
    stubFetch({ "/api/data-model": env({}) });
    const { unmount } = renderWithApp(<DataModel />);
    expect(await screen.findByText("No tables in the data model")).toBeInTheDocument();
    unmount();
    stubFetch({ "/api/data-model": { __reject: true } });
    renderWithApp(<DataModel />);
    expect(await screen.findByText("The data model could not load")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});
