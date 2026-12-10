// Presentation defaults: Databricks products (badges + legend) and the swimlanes of the Excess Inventory Transfer
// data model — Unity Catalog bronze → silver → gold, then the two Lakebase schemas (synced serving copies and the
// app's own workflow system of record). A payload's schema comments override each lane's one-line meaning.
import type { ErLane, ErProduct } from "./types";

export const PRODUCTS: Record<string, ErProduct> = {
  "unity-catalog": { key: "unity-catalog", label: "Unity Catalog", role: "Governed tables, comments, permissions and lineage for every analytical layer" },
  "delta-lake": { key: "delta-lake", label: "Delta Lake", role: "Open table format of the medallion layers" },
  lakebase: { key: "lakebase", label: "Lakebase", role: "Managed Postgres: synced gold tables for millisecond reads and the app's workflow system of record" },
  mlflow: { key: "mlflow", label: "MLflow", role: "Experiments and registered models in Unity Catalog" },
  genie: { key: "genie", label: "Genie", role: "Natural-language questions over governed tables" },
  "databricks-apps": { key: "databricks-apps", label: "Databricks Apps", role: "The app itself: reads governed data, writes only its own workflow state" },
  databricks: { key: "databricks", label: "Databricks", role: "The platform boundary" },
};

/** Products the legend explains, in order. */
export const LEGEND_PRODUCTS = ["unity-catalog", "delta-lake", "lakebase", "databricks-apps"];

export const MEDALLION_LANES: ErLane[] = [
  { id: "bronze", title: "Bronze", tag: "raw feeds", hue: 22, sat: 78, products: ["unity-catalog", "delta-lake"],
    meaning: "ERP, planning and rate-card extracts as landed", storage: "Unity Catalog Delta tables" },
  { id: "silver", title: "Silver", tag: "conformed", hue: 214, sat: 22, products: ["unity-catalog", "delta-lake"],
    meaning: "Location × SKU positions and the conformed legacy history", storage: "Unity Catalog Delta tables" },
  { id: "gold", title: "Gold", tag: "decision", hue: 40, sat: 88, products: ["unity-catalog", "delta-lake"],
    meaning: "Excess, ranked transfer opportunities, lanes and the legacy baseline", storage: "Unity Catalog Delta tables" },
  { id: "lakebase_serving", title: "Lakebase serving", tag: "synced", hue: 190, sat: 62, products: ["lakebase"],
    meaning: "Gold tables synced into Postgres for millisecond reads (read-only)", storage: "Lakebase Postgres · synced tables" },
  { id: "lakebase_app", title: "Lakebase app schema", tag: "system of record", hue: 160, sat: 58, products: ["lakebase"],
    meaning: "The workflow system of record: requests, steps, comments, rules, waves, audit", storage: "Lakebase Postgres · owned by the app" },
];

export const LANE_ORDER = MEDALLION_LANES.map((l) => l.id);

/** A lane for a layer the defaults do not know (kept neutral so it never looks like a status colour). */
export function fallbackLane(id: string): ErLane {
  return { id, title: id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, " "), tag: "layer", hue: 220, sat: 10, products: ["unity-catalog"],
    meaning: "", storage: "" };
}
