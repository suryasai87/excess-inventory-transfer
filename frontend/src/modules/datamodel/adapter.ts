// Excess Inventory Transfer adapter: GET /api/data-model (CONTRACT §7) → ErModel.
//
//   {schemas, tables:[{name, schema, layer, comment, primary_key, columns:[{name, type, comment, pk, fk}]}],
//    domains:[{name, description, tables}], relationships:[{from:"table.col", to:"table.col", label}],
//    primary_keys:{table:[cols]}, architecture:{nodes:[{id, label, kind, lane, sublabel}], edges:[{from, to, label}]}}
//
// Layers: bronze · silver · gold (Unity Catalog) · lakebase_serving (gold synced into Postgres) · lakebase_app (the
// workflow system of record). Gold tables exist twice (UC + the synced copy), so a bare "table" reference resolves
// to the copy in the same store as the other end of a relationship, else the Unity Catalog original.
// Tolerant by design: an older or partial payload still produces a model, with the missing parts derived
// client-side and flagged in `derived` so the UI can say so. Never throws.
import { LANE_ORDER, MEDALLION_LANES, fallbackLane } from "./config";
import type {
  ErArchEdge, ErArchNode, ErColumn, ErDomain, ErEnd, ErFact, ErLane, ErModel, ErRelationship, ErTable,
} from "./types";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : d);
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** Plain-language names for the entity view (everything else is humanized). */
export const TABLE_LABELS: Record<string, string> = {
  bronze_location_master: "Locations (plant master)",
  bronze_material_master: "Materials (SKU master)",
  bronze_inventory_snapshot: "Batch stock snapshot",
  bronze_demand_forecast: "Demand forecast",
  bronze_product_registration: "Product registrations",
  bronze_lane_cost: "Lane rate card",
  bronze_transfer_history: "Legacy transfer history",
  silver_inventory_position: "Inventory position",
  silver_transfer_history: "Legacy history (conformed)",
  gold_excess_position: "Excess positions",
  gold_transfer_opportunity: "Transfer opportunities",
  gold_lane_summary: "Lane summary",
  gold_cycle_time_monthly: "Legacy cycle time (monthly)",
  gold_misroute_causes: "Legacy misroute causes",
  person: "People directory",
  routing_rule: "Routing rules",
  routing_rule_version: "Rule versions (append-only)",
  transfer_wave: "Transfer waves",
  transfer_request: "Transfer requests",
  approval_step: "Approval steps",
  reroute_event: "Reroutes",
  comment: "Comments & threads",
  notification: "Notifications",
  activity_event: "Activity feed",
  sap_movement_order: "SAP STOs (simulated)",
  action_receipt: "Idempotency receipts",
  audit_trail: "Audit trail",
  e_signature: "E-signatures",
  app_role: "App roles",
};

export function humanize(name: string): string {
  const s = name.replace(/^(bronze|silver|gold)_/, "").replace(/_/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : name;
}

/** Lane of a table from its layer (CONTRACT §7), else its schema / name prefix. */
export function laneOf(layer: string, schema = "", name = ""): string {
  const l = layer.toLowerCase().replace(/[\s-]+/g, "_");
  if (LANE_ORDER.includes(l)) return l;
  const hint = `${l} ${schema.toLowerCase()}`;
  if (/serving|synced/.test(hint)) return "lakebase_serving";
  if (/lakebase|postgres|app_schema/.test(hint) || /(^|\s)eit(_dev)?(\s|$)/.test(hint)) return "lakebase_app";
  for (const id of ["bronze", "silver", "gold"]) if (hint.includes(id) || name.startsWith(`${id}_`)) return id;
  return l || "other";
}

const isLakebase = (lane: string) => lane.startsWith("lakebase");

const firstSentence = (s: string) => {
  const m = /^(.+?[.;])(\s|$)/.exec(s.trim());
  return (m ? m[1] : s).trim();
};

const slug = (s: string) => s.toLowerCase().replace(/&/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** `*_id` leading column → key (the same rule as the backend's PK inference). */
export function inferPrimaryKey(columns: { name: string }[]): string[] {
  const c = columns[0]?.name ?? "";
  return /^[a-z0-9_]*_id$/.test(c) ? [c] : [];
}

/** "schema.table.col" | "schema.table.(a,b)" | "table.col" → end (table resolved against the known ids). */
export function parseEnd(s: string, known?: Set<string>): ErEnd {
  const raw = String(s ?? "").trim();
  let table: string;
  let columns: string[];
  const m = /^(.+)\.\(([^)]*)\)$/.exec(raw);
  if (m) {
    table = m[1];
    columns = m[2].split(",").map((c) => c.trim()).filter(Boolean);
  } else {
    const i = raw.lastIndexOf(".");
    table = i > 0 ? raw.slice(0, i) : raw;
    columns = i > 0 ? [raw.slice(i + 1)] : [];
  }
  if (known && !known.has(table)) {
    const hit = [...known].filter((k) => k.endsWith(`.${table}`));
    if (hit.length === 1) table = hit[0];
  }
  return { table, columns };
}

// ── tables ──────────────────────────────────────────────────────────────────────────────────────────────────
interface RawTable { o: Obj; schema: string; layer: string }
interface SchemaInfo { comment: string; full: string }

const DEFAULT_SCHEMA: Record<string, string> = {
  bronze: "excess_inventory", silver: "excess_inventory", gold: "excess_inventory",
  lakebase_serving: "excess_inventory_serving", lakebase_app: "eit",
};

function collectTables(p: Obj): { raw: RawTable[]; schemas: Map<string, SchemaInfo> } {
  const raw: RawTable[] = [];
  const schemas = new Map<string, SchemaInfo>();
  const s = p.schemas;
  if (Array.isArray(s)) {
    for (const x of s) {
      const so = obj(x);
      const name = typeof x === "string" ? x : str(so.name) || str(so.schema);
      if (!name) continue;
      schemas.set(name, { comment: str(so.comment), full: str(so.full_name) });
      for (const t of arr(so.tables)) raw.push({ o: obj(t), schema: name, layer: str(obj(t).layer) || str(so.layer) });
    }
  } else if (s && typeof s === "object") {
    for (const [k, v] of Object.entries(s as Obj)) schemas.set(k, { comment: typeof v === "string" ? v : str(obj(v).comment), full: str(obj(v).full_name) });
  }
  const flat: [string | undefined, unknown][] = Array.isArray(p.tables) ? p.tables.map((t) => [undefined, t]) : Object.entries(obj(p.tables));
  for (const [key, t] of flat) {
    const o = obj(t);
    const ref = str(o.name) || str(o.table) || key || "";
    const parts = ref.split(".");
    const schema = str(o.schema) || (parts.length > 1 ? parts[parts.length - 2] : "");
    raw.push({ o: { ...o, name: parts[parts.length - 1] }, schema, layer: str(o.layer) });
  }
  const lb = obj(p.lakebase);
  for (const t of arr(lb.tables)) raw.push({ o: obj(t), schema: str(lb.schema), layer: str(obj(t).layer) || "lakebase_app" });
  return { raw, schemas };
}

function toTable(r: RawTable, pkMap: Obj, derivedPk: { v: boolean }): ErTable | null {
  const o = r.o;
  let name = str(o.name) || str(o.table);
  if (name.includes(".")) name = name.split(".").pop()!;
  if (!name) return null;
  const lane = laneOf(r.layer, r.schema, name);
  const schema = r.schema || DEFAULT_SCHEMA[lane] || lane;
  const id = `${schema}.${name}`;
  const columns: ErColumn[] = arr(o.columns).map((c) => {
    const co = obj(c);
    return { name: str(co.name) || str(co.column), type: str(co.type) || str(co.data_type) || "?", comment: str(co.comment),
      pk: co.pk === true || co.primary_key === true, nullable: typeof co.nullable === "boolean" ? co.nullable : null };
  }).filter((c) => c.name);
  const has = (c: string) => columns.some((x) => x.name === c);
  const declared = [arr(o.primary_key), arr(pkMap[id]), arr(pkMap[name])].map((a) => a.map(String).filter(has)).find((a) => a.length) ?? [];
  let pk = declared;
  let pkSource: ErTable["pkSource"] = null;
  if (pk.length) pkSource = o.primary_key_source === "inferred" ? "inferred" : "declared";
  else if (columns.some((c) => c.pk)) { pk = columns.filter((c) => c.pk).map((c) => c.name); pkSource = "api"; }
  else { pk = inferPrimaryKey(columns); pkSource = pk.length ? "derived" : null; if (pk.length) derivedPk.v = true; }
  for (const c of columns) c.pk = pk.includes(c.name);
  const base = TABLE_LABELS[name] ?? humanize(name);
  return {
    id, name, label: lane === "lakebase_serving" ? `${base} (synced)` : base, schema, fullName: str(o.full_name) || id,
    lane, domain: str(o.domain), store: isLakebase(lane) ? "lakebase" : "uc", comment: str(o.comment),
    rowCount: num(o.row_count) ?? num(o.rows), primaryKey: pk, pkSource, producer: str(o.producer) || null, columns,
  };
}

/** "table", "schema.table" or "catalog.schema.table" → every table it may name (a bare gold name has two copies). */
function makeResolver(tables: ErTable[]) {
  const byId = new Map(tables.map((t) => [t.id, t]));
  const byName = new Map<string, ErTable[]>();
  for (const t of tables) byName.set(t.name, [...(byName.get(t.name) ?? []), t]);
  return (ref: string): ErTable[] => {
    const parts = ref.trim().split(".").filter(Boolean);
    for (let i = 0; i < parts.length - 1; i++) {
      const hit = byId.get(parts.slice(i).join("."));
      if (hit) return [hit];
    }
    return parts.length ? byName.get(parts[parts.length - 1]) ?? [] : [];
  };
}

/** Split "x.y.col" / "x.y.(a,b)" into the table reference and its columns (no resolution). */
function splitEnd(s: string): { ref: string; columns: string[] } {
  const e = parseEnd(s);
  return { ref: e.table, columns: e.columns };
}

/** Pick the pair of candidate tables for a relationship: same store first, then the Unity Catalog originals. */
function pickPair(fc: ErTable[], tc: ErTable[]): [ErTable, ErTable] | null {
  let best: [ErTable, ErTable] | null = null;
  let score = Infinity;
  for (const a of fc) for (const b of tc) {
    const s = (a.store === b.store ? 0 : 2) + (a.store === "uc" ? 0 : 1) + (b.store === "uc" ? 0 : 1);
    if (s < score) { score = s; best = [a, b]; }
  }
  return best;
}

// ── architecture ────────────────────────────────────────────────────────────────────────────────────────────
interface SystemDefaults { match: RegExp; summary: string; targets: string[]; facts: ErFact[] }
/** What each system of record outside the boundary feeds (CONTRACT §7 / model/lakehouse.yml). */
const SYSTEMS: SystemDefaults[] = [
  { match: /sap|s\/4|erp/i, summary: "ERP system of record for plants, materials and batch stock",
    targets: ["bronze_location_master", "bronze_material_master", "bronze_inventory_snapshot"],
    facts: [{ label: "App reads", value: "Plant master, material master and batch stock (synthetic extracts)" },
      { label: "App writes", value: "Nothing: stock transport orders are SIMULATED in the app schema" }, { label: "Write-back", value: "No (simulated)" }] },
  { match: /ibp|demand plan|forecast/i, summary: "Consensus demand forecast per location, SKU and month",
    targets: ["bronze_demand_forecast"],
    facts: [{ label: "App reads", value: "Monthly consensus forecast (synthetic extract)" }, { label: "Write-back", value: "No" }] },
  { match: /rate card|logistic|freight/i, summary: "Freight, duty and lead-time assumptions per region-to-region lane",
    targets: ["bronze_lane_cost"],
    facts: [{ label: "App reads", value: "Lane cost assumptions used to cost every move" }, { label: "Write-back", value: "No" }] },
];
const DEFAULT_SYSTEMS = [
  { id: "sap", label: "SAP S/4HANA (ERP)", sub: "plants · materials · stock" },
  { id: "ibp", label: "Demand planning (IBP)", sub: "consensus forecast" },
  { id: "rate_card", label: "Logistics rate card", sub: "freight · duty · lead time" },
];

const KIND_MAP: Record<string, ErArchNode["kind"]> = {
  external: "external", uc: "layer", layer: "layer", ml: "layer", lakebase: "store", store: "store", app: "service", service: "service", consumer: "consumer",
};
const KIND_PRODUCTS: Record<string, string[]> = {
  uc: ["unity-catalog", "delta-lake"], layer: ["unity-catalog", "delta-lake"], ml: ["unity-catalog", "mlflow"], lakebase: ["lakebase"],
  store: ["lakebase"], app: ["databricks-apps"], service: ["databricks-apps"],
};

const monoOf = (label: string) => label.replace(/[^A-Za-z ]/g, " ").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const edgeKind = (label: string, kind: string) => kind || (/write/i.test(label) ? "write" : /sync|publish/i.test(label) ? "publish" : "flow");

/** Grid positions for nodes the payload did not place: UC lanes then serving on row 0, the app after them, its schema below. */
function place(nodes: ErArchNode[], explicit: Set<string>) {
  const taken = new Set(nodes.filter((n) => explicit.has(n.id)).map((n) => `${n.col},${n.row}`));
  const free = (row: number, from = 1) => { let c = from; while (taken.has(`${c},${row}`)) c += 1; return c; };
  const put = (n: ErArchNode, col: number, row: number) => { n.col = col; n.row = row; taken.add(`${col},${row}`); };
  const todo = nodes.filter((n) => n.zone === "inside" && !explicit.has(n.id));
  const rank = (n: ErArchNode) => (n.lane ? LANE_ORDER.indexOf(n.lane) : -1);
  const flow = todo.filter((n) => rank(n) >= 0 && n.lane !== "lakebase_app").sort((a, b) => rank(a) - rank(b));
  for (const n of flow) put(n, free(0), 0);
  const apps = todo.filter((n) => n.kind === "service" || n.kind === "consumer");
  for (const n of apps) put(n, free(0), 0);
  const appCol = apps[0]?.col;
  for (const n of todo.filter((x) => x.lane === "lakebase_app")) put(n, appCol !== undefined ? free(1, appCol) : free(0), appCol !== undefined ? 1 : 0);
  for (const n of todo.filter((x) => !flow.includes(x) && !apps.includes(x) && x.lane !== "lakebase_app")) put(n, free(1), 1);
  let row = 0;
  for (const n of nodes.filter((x) => x.zone === "outside" && !explicit.has(x.id))) { n.col = 0; n.row = row++; }
}

function deriveArchitecture(tables: ErTable[], lanes: ErLane[], resolveUc: (n: string) => string | null): { nodes: ErArchNode[]; edges: ErArchEdge[] } {
  const nodes: ErArchNode[] = [];
  for (const s of DEFAULT_SYSTEMS) {
    const d = SYSTEMS.find((x) => x.match.test(s.label))!;
    const targets = d.targets.map(resolveUc).filter((t): t is string => !!t);
    if (!targets.length) continue;
    nodes.push({ id: s.id, label: s.label, sub: s.sub, kind: "external", zone: "outside", col: 0, row: nodes.length, lane: null, products: [],
      logo: null, mono: monoOf(s.label), summary: d.summary, facts: d.facts, items: [], tables: null, rows: null, targets });
  }
  for (const l of lanes) {
    const ts = tables.filter((t) => t.lane === l.id);
    nodes.push({ id: l.id, label: l.title, sub: l.tag, kind: isLakebase(l.id) ? "store" : "layer", zone: "inside", col: 0, row: 0, lane: l.id,
      products: l.products, logo: null, mono: l.title.slice(0, 2), summary: l.meaning, facts: [{ label: "Tables", value: String(ts.length) }], items: [],
      tables: ts.length, rows: ts.every((t) => t.rowCount !== null) ? ts.reduce((n, t) => n + (t.rowCount ?? 0), 0) : null, targets: [] });
  }
  nodes.push({ id: "app", label: "Transfer app", sub: "Databricks App · excess-inventory-transfer", kind: "service", zone: "inside", col: 0, row: 0, lane: null,
    products: ["databricks-apps"], logo: null, mono: "TA", summary: "Reads governed data, writes only its own workflow state", facts: [], items: [],
    tables: null, rows: null, targets: [] });
  place(nodes, new Set());
  const ids = new Set(nodes.map((n) => n.id));
  const edges: ErArchEdge[] = [];
  const add = (from: string, to: string, label: string, kind: string) => {
    if (ids.has(from) && ids.has(to)) edges.push({ id: `darch-${from}-${to}`, from, to, label, kind });
  };
  for (const n of nodes.filter((x) => x.zone === "outside")) add(n.id, lanes.find((l) => !isLakebase(l.id))?.id ?? "", "extract", "flow");
  const flow = lanes.filter((l) => l.id !== "lakebase_app").map((l) => l.id);
  flow.slice(1).forEach((id, i) => add(flow[i], id, id === "lakebase_serving" ? "synced tables" : "feeds", id === "lakebase_serving" ? "publish" : "flow"));
  if (flow.length) add(flow[flow.length - 1], "app", "reads", "flow");
  add("app", "lakebase_app", "governed writes", "write");
  return { nodes, edges };
}

// ── model ───────────────────────────────────────────────────────────────────────────────────────────────────
/** Normalise the /api/data-model payload (envelope `data`, or the envelope itself) into the generic ErModel. */
export function toErModel(payload: unknown): ErModel {
  let p = obj(payload);
  if (!("schemas" in p) && !("tables" in p) && "data" in p) p = obj(p.data);
  const { raw, schemas } = collectTables(p);
  const pkMap = obj(p.primary_keys);
  const derivedPk = { v: false };
  const seen = new Set<string>();
  const tables: ErTable[] = [];
  for (const r of raw) {
    const t = toTable(r, pkMap, derivedPk);
    if (t && !seen.has(t.id)) { seen.add(t.id); tables.push(t); }
  }
  const byId = new Map(tables.map((t) => [t.id, t]));
  const resolve = makeResolver(tables);
  const resolveUc = (ref: string): string | null => {
    const c = resolve(ref);
    return (c.find((t) => t.store === "uc") ?? c[0])?.id ?? null;
  };

  // lanes (bronze → silver → gold → Lakebase serving → Lakebase app, then anything unknown)
  const laneIds = [...new Set(tables.map((t) => t.lane))].sort((a, b) => {
    const ia = LANE_ORDER.indexOf(a), ib = LANE_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  const lanes: ErLane[] = laneIds.map((id) => {
    const base = MEDALLION_LANES.find((l) => l.id === id) ?? fallbackLane(id);
    const schema = tables.find((t) => t.lane === id)?.schema ?? "";
    const info = schemas.get(schema);
    const storage = isLakebase(id) ? `Lakebase · ${schema}` : info?.full || schema || base.storage;
    // one UC schema holds bronze, silver and gold, so its comment does not describe a single lane
    const own = info?.comment && (isLakebase(id) || tables.every((t) => t.schema !== schema || t.lane === id));
    return { ...base, meaning: own ? firstSentence(info!.comment) : base.meaning, storage };
  });

  // domains: declared by the payload ({name, description, tables}), else the tables' own domain, else one per layer
  let derivedDomains = false;
  let domains: ErDomain[] = [];
  const placed = new Set<string>();
  for (const d of arr(p.domains)) {
    const o = obj(d);
    const name = str(o.name) || str(o.id);
    const id = str(o.id) || slug(name);
    if (!id || domains.some((x) => x.id === id)) continue;
    const ts: string[] = [];
    for (const ref of arr(o.tables).map(String)) for (const t of resolve(ref)) if (!placed.has(t.id)) { placed.add(t.id); ts.push(t.id); }
    domains.push({ id, name, summary: str(o.description) || str(o.summary) || str(o.comment), tables: ts });
  }
  for (const t of tables) {
    if (placed.has(t.id)) continue;
    let d = t.domain ? domains.find((x) => x.id === t.domain || x.name === t.domain || x.id === slug(t.domain)) : undefined;
    if (!d) {
      derivedDomains = true;
      const lane = lanes.find((l) => l.id === t.lane)!;
      const id = `layer:${t.lane}`;
      d = domains.find((x) => x.id === id);
      if (!d) {
        d = { id, name: `${lane.title} · ${t.schema}`, summary: lane.meaning, tables: [] };
        domains.push(d);
      }
    }
    d.tables.push(t.id);
    placed.add(t.id);
  }
  domains = domains.filter((d) => d.tables.length > 0);
  for (const d of domains) for (const t of d.tables) byId.get(t)!.domain = d.id;

  // relationships: declared (+ column-level fk), else derived by key names
  const cols = new Map(tables.map((t) => [t.id, new Set(t.columns.map((c) => c.name))]));
  const okEnd = (e: ErEnd) => byId.has(e.table) && e.columns.length > 0 && e.columns.every((c) => cols.get(e.table)!.has(c));
  const rels: ErRelationship[] = [];
  const relKeys = new Set<string>();
  const addRel = (from: { ref: string; columns: string[] }, to: { ref: string; columns: string[] }, label: string, kind: string, id?: string) => {
    const pair = pickPair(resolve(from.ref), resolve(to.ref));
    if (!pair) return;
    const r: ErRelationship = { id: id || `rel-${rels.length + 1}`, from: { table: pair[0].id, columns: from.columns }, to: { table: pair[1].id, columns: to.columns }, label, kind };
    const key = `${r.from.table}.${r.from.columns.join(",")}>${r.to.table}.${r.to.columns.join(",")}`;
    if (!okEnd(r.from) || !okEnd(r.to) || relKeys.has(key)) return;
    relKeys.add(key);
    rels.push(r);
  };
  for (const x of arr(p.relationships)) {
    if (Array.isArray(x)) {
      const [f, t, label] = x.map((v) => str(v));
      addRel(splitEnd(f), splitEnd(t), label, "");
      continue;
    }
    const o = obj(x);
    const from = str(o.from_table) ? { ref: str(o.from_table), columns: arr(o.from_columns).map(String) } : splitEnd(str(o.from));
    const to = str(o.to_table) ? { ref: str(o.to_table), columns: arr(o.to_columns).map(String) } : splitEnd(str(o.to));
    addRel(from, to, str(o.label), str(o.kind), str(o.id));
  }
  let columnFks = 0;
  for (const r of raw) {
    const name = (str(r.o.name) || str(r.o.table)).split(".").pop() ?? "";
    for (const c of arr(r.o.columns)) {
      const co = obj(c);
      const fk = typeof co.fk === "string" ? co.fk : str(obj(co.fk).table) ? `${str(obj(co.fk).table)}.${str(obj(co.fk).column)}` : "";
      if (!fk || !name) continue;
      columnFks += 1;
      const schema = r.schema || DEFAULT_SCHEMA[laneOf(r.layer, r.schema, name)] || "";
      addRel({ ref: schema ? `${schema}.${name}` : name, columns: [str(co.name)] }, splitEnd(fk), str(co.name), "column");
    }
  }
  const derivedRels = !Array.isArray(p.relationships) && columnFks === 0;
  const relationships = derivedRels ? deriveRelationships(tables) : rels;

  // architecture: declared (positions derived when the payload omits them), else derived from the lanes
  const a = obj(p.architecture);
  const explicit = new Set<string>();
  let extRow = 0;
  let nodes: ErArchNode[] = arr(a.nodes).map((n): ErArchNode | null => {
    const o = obj(n);
    const id = str(o.id);
    if (!id) return null;
    const rawKind = str(o.kind);
    const kind = KIND_MAP[rawKind] ?? "service";
    const zone = str(o.zone) === "outside" || kind === "external" ? "outside" : "inside";
    const label = str(o.label) || id;
    const sys = zone === "outside" ? SYSTEMS.find((s) => s.match.test(label)) : undefined;
    const laneRaw = str(o.lane);
    const lane = laneRaw ? laneOf(laneRaw) : "";
    const laneObj = lanes.find((l) => l.id === lane);
    const ts = laneObj ? tables.filter((t) => t.lane === lane) : [];
    const facts: ErFact[] = arr(o.facts).map((f) => ({ label: str(obj(f).label), value: str(obj(f).value) })).filter((f) => f.label && f.value);
    const col = num(o.col), row = num(o.row);
    if (col !== null && row !== null) explicit.add(id);
    const declaredTargets = arr(o.targets).map(String);
    return {
      id, label, sub: str(o.sublabel) || str(o.vendor) || str(o.sub), kind, zone,
      col: col ?? 0, row: row ?? (zone === "outside" ? extRow++ : 0), lane: laneObj ? lane : null,
      products: arr(o.products).length ? arr(o.products).map(String) : KIND_PRODUCTS[rawKind] ?? [], logo: str(o.logo) || null,
      mono: str(o.mono) || monoOf(label),
      summary: str(o.summary) || str(o.description) || sys?.summary || laneObj?.meaning || "",
      facts: facts.length ? facts : sys?.facts ?? (laneObj ? [{ label: "Tables", value: String(ts.length) }] : []),
      items: arr(o.items).map((v) => str(v)).filter(Boolean),
      tables: num(o.tables) ?? (laneObj ? ts.length : null),
      rows: num(o.rows) ?? (laneObj && ts.length && ts.every((t) => t.rowCount !== null) ? ts.reduce((s, t) => s + (t.rowCount ?? 0), 0) : null),
      targets: (declaredTargets.length ? declaredTargets : sys?.targets ?? []).map(resolveUc).filter((t): t is string => !!t),
    };
  }).filter((n): n is ErArchNode => !!n);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edgeIds = new Set<string>();
  let edges: ErArchEdge[] = arr(a.edges).map((e, i) => {
    const o = obj(e);
    const label = str(o.label);
    let id = str(o.id) || `arch-${str(o.from)}-${str(o.to)}`;
    if (edgeIds.has(id)) id = `${id}-${i}`;
    edgeIds.add(id);
    return { id, from: str(o.from), to: str(o.to), label, kind: edgeKind(label, str(o.kind)) };
  }).filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to) && e.from !== e.to);
  const derivedArch = nodes.length === 0;
  if (derivedArch) ({ nodes, edges } = deriveArchitecture(tables, lanes, resolveUc));
  else place(nodes, explicit);

  return {
    title: str(a.title) || "Excess Inventory Transfer — data model",
    boundary: str(a.boundary) || "Databricks",
    boundaryNote: "Unity Catalog governs every analytical layer · the app writes only its own Lakebase schema",
    tables, domains, relationships, lanes, architecture: { nodes, edges },
    derived: { domains: derivedDomains, relationships: derivedRels, architecture: derivedArch, primaryKeys: derivedPk.v },
    footnote: "Synthetic data (Halcyon MedTech) · SAP S/4HANA is simulated · logical foreign keys are documented, not enforced",
  };
}

/** FKs by key names (fallback only): a `*_id` column points at the single table that leads with that key. */
function deriveRelationships(tables: ErTable[]): ErRelationship[] {
  const owners = new Map<string, ErTable[]>();
  for (const t of tables) if (t.primaryKey.length === 1) owners.set(t.primaryKey[0], [...(owners.get(t.primaryKey[0]) ?? []), t]);
  const out: ErRelationship[] = [];
  for (const t of tables) {
    for (const c of t.columns) {
      if (!/_id$/.test(c.name)) continue;
      const list = (owners.get(c.name) ?? []).filter((o) => o.id !== t.id);
      const owner = list.find((o) => o.store === t.store) ?? (list.length === 1 ? list[0] : undefined);
      if (!owner) continue;
      // a table's own single key only links a synced copy to its Unity Catalog original (one direction)
      const ownKey = t.primaryKey.length === 1 && t.primaryKey[0] === c.name;
      if (ownKey && !(t.lane === "lakebase_serving" && owner.store === "uc" && owner.name === t.name)) continue;
      out.push({ id: `drel-${out.length + 1}`, from: { table: t.id, columns: [c.name] }, to: { table: owner.id, columns: [c.name] },
        label: c.name, kind: "derived" });
    }
  }
  return out;
}
