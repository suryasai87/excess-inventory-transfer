import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/data-model.json";
import { humanize, inferPrimaryKey, laneOf, parseEnd, toErModel } from "./adapter";

/** The CONTRACT §7 payload without the additive ER fields (what an older backend returns). */
function v1Payload(): unknown {
  const d = JSON.parse(JSON.stringify(fixture)) as Record<string, unknown>;
  delete d.domains;
  delete d.relationships;
  delete d.architecture;
  delete d.primary_keys;
  for (const t of d.tables as Record<string, unknown>[]) {
    delete t.primary_key;
    for (const c of t.columns as Record<string, unknown>[]) { delete c.pk; delete c.fk; }
  }
  return d;
}

const MINIMAL = {
  tables: [
    { name: "gold_transfer_opportunity", layer: "gold", columns: [{ name: "opportunity_id", type: "STRING" }, { name: "sku", type: "STRING" }] },
    { name: "bronze_material_master", layer: "bronze", columns: [{ name: "sku", type: "STRING" }, { name: "franchise", type: "STRING" }] },
    { name: "transfer_request", layer: "lakebase_app", columns: [{ name: "request_id", type: "TEXT" }, { name: "opportunity_id", type: "TEXT" }] },
  ],
};

const ID = {
  opp: "excess_inventory.gold_transfer_opportunity",
  oppSynced: "excess_inventory_serving.gold_transfer_opportunity",
  excess: "excess_inventory.gold_excess_position",
  material: "excess_inventory.bronze_material_master",
  request: "eit.transfer_request",
};

describe("toErModel — full CONTRACT §7 payload", () => {
  const m = toErModel(fixture);

  it("reads every Unity Catalog and Lakebase table into its lane, with keys and plain names", () => {
    expect(m.tables).toHaveLength(34);
    expect(m.tables.filter((t) => t.store === "lakebase")).toHaveLength(20);
    expect(m.lanes.map((l) => l.id)).toEqual(["bronze", "silver", "gold", "lakebase_serving", "lakebase_app"]);
    expect(m.tables.find((t) => t.id === ID.opp)).toMatchObject({
      name: "gold_transfer_opportunity", label: "Transfer opportunities", lane: "gold", store: "uc",
      domain: "inventory-opportunities", primaryKey: ["opportunity_id"], pkSource: "declared",
    });
    expect(m.tables.find((t) => t.id === ID.oppSynced)).toMatchObject({
      label: "Transfer opportunities (synced)", lane: "lakebase_serving", store: "lakebase", domain: "inventory-opportunities",
    });
    expect(m.tables.find((t) => t.id === "eit.app_role")!.primaryKey).toEqual(["email", "role"]);
    expect(m.tables.find((t) => t.id === "eit.person")!.columns[0]).toMatchObject({ name: "email", pk: true });
    expect(m.lanes.find((l) => l.id === "lakebase_serving")).toMatchObject({ meaning: "Gold tables synced into Lakebase (read-only).", storage: "Lakebase · excess_inventory_serving" });
    expect(m.lanes.find((l) => l.id === "gold")!.storage).toBe("main.excess_inventory");
  });

  it("takes the declared domains, relationships and architecture as-is (nothing derived)", () => {
    expect(m.derived).toEqual({ domains: false, relationships: false, architecture: false, primaryKeys: false });
    expect(m.domains.map((d) => d.id)).toEqual(["network-product", "inventory-opportunities", "legacy-baseline", "transfer-workflow",
      "collaboration", "routing-governance", "planning-waves", "execution-sap"]);
    expect(m.domains[0]).toMatchObject({ name: "Network & product" });
    expect(m.domains[0].summary).toMatch(/^Locations, SKUs/);
    const all = m.domains.flatMap((d) => d.tables);
    expect(all).toHaveLength(34);
    expect(new Set(all).size).toBe(34);
    expect(m.relationships).toHaveLength(36);
  });

  it("resolves a bare gold name to the copy in the same store as the other end", () => {
    const fromApp = m.relationships.find((r) => r.from.table === ID.request && r.from.columns[0] === "opportunity_id")!;
    expect(fromApp.to.table).toBe(ID.oppSynced);
    const fromGold = m.relationships.find((r) => r.label === "excess of SKU")!;
    expect(fromGold).toMatchObject({ from: { table: ID.excess, columns: ["sku"] }, to: { table: ID.material, columns: ["sku"] } });
    expect(m.relationships.find((r) => r.label === "synced copy")).toMatchObject({ from: { table: ID.oppSynced }, to: { table: ID.opp } });
    expect(m.relationships.some((r) => r.from.table === "eit.person" && r.to.table === "eit.person")).toBe(true);
  });

  it("places the architecture: systems of record outside, UC → serving → app on one row, the app schema below the app", () => {
    const at = (id: string) => m.architecture.nodes.find((n) => n.id === id)!;
    expect(m.architecture.nodes.map((n) => n.id)).toEqual(["sap", "ibp", "rate_card", "uc_bronze", "uc_silver", "uc_gold", "lb_serving", "app", "lb_app"]);
    expect(at("sap")).toMatchObject({ zone: "outside", kind: "external", col: 0, row: 0, label: "SAP S/4HANA (ERP)", sub: "plants · materials · stock" });
    expect(at("sap").targets).toEqual(["excess_inventory.bronze_location_master", ID.material, "excess_inventory.bronze_inventory_snapshot"]);
    expect(at("sap").facts.find((f) => f.label === "Write-back")!.value).toBe("No (simulated)");
    expect(at("rate_card").targets).toEqual(["excess_inventory.bronze_lane_cost"]);
    expect(["uc_bronze", "uc_silver", "uc_gold", "lb_serving", "app"].map((id) => [at(id).col, at(id).row])).toEqual([[1, 0], [2, 0], [3, 0], [4, 0], [5, 0]]);
    expect([at("lb_app").col, at("lb_app").row]).toEqual([5, 1]);
    expect(at("uc_gold")).toMatchObject({ lane: "gold", kind: "layer", tables: 5, products: ["unity-catalog", "delta-lake"] });
    expect(at("lb_app")).toMatchObject({ lane: "lakebase_app", kind: "store", tables: 15 });
    expect(at("app")).toMatchObject({ kind: "service", lane: null, products: ["databricks-apps"] });
    expect(m.architecture.edges).toHaveLength(8);
    expect(m.architecture.edges.find((e) => e.to === "lb_app")!.kind).toBe("write");
    expect(m.architecture.edges.find((e) => e.to === "lb_serving")!.kind).toBe("publish");
  });
});

describe("toErModel — degraded payloads never crash", () => {
  it("v1 payload (no domains / relationships / architecture / keys): derives them and says so", () => {
    const m = toErModel(v1Payload());
    expect(m.tables).toHaveLength(34);
    expect(m.derived).toEqual({ domains: true, relationships: true, architecture: true, primaryKeys: true });
    expect(m.domains.map((d) => d.id)).toEqual(["layer:bronze", "layer:silver", "layer:gold", "layer:lakebase_serving", "layer:lakebase_app"]);
    expect(m.domains.flatMap((d) => d.tables).sort()).toEqual(m.tables.map((t) => t.id).sort());
    expect(m.tables.find((t) => t.id === ID.request)!.primaryKey).toEqual(["request_id"]);
    expect(m.relationships.some((r) => r.from.table === "eit.approval_step" && r.to.table === ID.request)).toBe(true);
    // a synced copy links to its original once, never back
    expect(m.relationships.filter((r) => r.from.columns[0] === "opportunity_id" && [r.from.table, r.to.table].sort().join() === [ID.opp, ID.oppSynced].sort().join()))
      .toEqual([expect.objectContaining({ from: { table: ID.oppSynced, columns: ["opportunity_id"] }, to: { table: ID.opp, columns: ["opportunity_id"] } })]);
    const ids = m.architecture.nodes.map((n) => n.id);
    expect(ids).toEqual(["sap", "ibp", "rate_card", "bronze", "silver", "gold", "lakebase_serving", "lakebase_app", "app"]);
    expect(m.architecture.edges.map((e) => `${e.from}>${e.to}`)).toEqual(["sap>bronze", "ibp>bronze", "rate_card>bronze", "bronze>silver", "silver>gold",
      "gold>lakebase_serving", "lakebase_serving>app", "app>lakebase_app"]);
  });

  it("minimal payload (no schema field): default schemas, lanes, inferred keys, derived FKs and per-layer domains", () => {
    const m = toErModel(MINIMAL);
    expect(m.tables.map((t) => t.id)).toEqual([ID.opp, ID.material, ID.request]);
    expect(m.lanes.map((l) => l.id)).toEqual(["bronze", "gold", "lakebase_app"]);
    expect(m.tables.find((t) => t.id === ID.opp)!.primaryKey).toEqual(["opportunity_id"]);
    expect(m.tables.find((t) => t.id === ID.material)!.primaryKey).toEqual([]);
    expect(m.relationships.map((r) => `${r.from.table}.${r.from.columns} → ${r.to.table}`)).toEqual([`${ID.request}.opportunity_id → ${ID.opp}`]);
    expect(m.domains.map((d) => d.name)).toEqual(["Gold · excess_inventory", "Bronze · excess_inventory", "Lakebase app schema · eit"]);
    // only the systems whose landing tables exist are drawn outside the boundary
    expect(m.architecture.nodes.filter((n) => n.zone === "outside").map((n) => n.id)).toEqual(["sap"]);
  });

  it("garbage, envelopes, column-level FKs and bad relationships", () => {
    for (const bad of [null, undefined, "x", 42, [], { schemas: 5 }, { tables: "nope" }, { lakebase: "nope" }]) {
      const m = toErModel(bad);
      expect(m.tables).toEqual([]);
      expect(m.domains).toEqual([]);
    }
    expect(toErModel({ data: MINIMAL, source: "synthetic" }).tables).toHaveLength(3);
    const withFk = toErModel({ tables: [MINIMAL.tables[0], { ...MINIMAL.tables[2], columns: [{ name: "request_id", type: "TEXT" },
      { name: "opportunity_id", type: "TEXT", fk: "gold_transfer_opportunity.opportunity_id" }] }] });
    expect(withFk.derived.relationships).toBe(false);
    expect(withFk.relationships).toEqual([expect.objectContaining({ from: { table: ID.request, columns: ["opportunity_id"] }, to: { table: ID.opp, columns: ["opportunity_id"] } })]);
    // relationships naming unknown tables or columns are dropped, not drawn
    const r = toErModel({ ...MINIMAL, relationships: [{ from: "transfer_request.nope", to: "gold_transfer_opportunity.opportunity_id", label: "x" },
      ["transfer_request.request_id", "missing.table.id", "y"]] });
    expect(r.relationships).toEqual([]);
    expect(r.derived.relationships).toBe(false);
  });
});

describe("adapter helpers", () => {
  it("parses ends, maps layers to lanes, infers keys and humanizes names", () => {
    expect(parseEnd("eit.approval_step.(request_id, stage)")).toEqual({ table: "eit.approval_step", columns: ["request_id", "stage"] });
    expect(parseEnd("transfer_request.request_id", new Set([ID.request]))).toEqual({ table: ID.request, columns: ["request_id"] });
    expect(laneOf("lakebase_serving")).toBe("lakebase_serving");
    expect(laneOf("Lakebase app")).toBe("lakebase_app");
    expect(laneOf("", "excess_inventory_serving")).toBe("lakebase_serving");
    expect(laneOf("", "eit")).toBe("lakebase_app");
    expect(laneOf("", "excess_inventory", "silver_inventory_position")).toBe("silver");
    expect(inferPrimaryKey([{ name: "wave_id" }, { name: "name" }])).toEqual(["wave_id"]);
    expect(inferPrimaryKey([{ name: "month" }, { name: "lane_id" }])).toEqual([]);
    expect(humanize("gold_lane_summary")).toBe("Lane summary");
    expect(humanize("action_receipt")).toBe("Action receipt");
  });
});
