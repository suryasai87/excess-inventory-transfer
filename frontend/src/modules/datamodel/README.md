# Data-model explorer (Architecture → Domains → Entities → Columns)

A zoomable ER explorer for a Databricks app's data page: systems of record outside the Databricks boundary,
Unity Catalog medallion layers + Lakebase as swimlanes, business domains, entities and columns with logical FKs.
Mouse-wheel / pinch zoom, pan, Fit to screen, click to zoom in, breadcrumb / Zoom out, hover traces relationships,
table drawer, **Export SVG** (vector, logos embedded) and **Download PNG** (2×) of the current level.

Ported from an earlier ER explorer: the curve / crow's-foot / anchor geometry, the SVG exporter and the xyflow
overlay technique come from there.

## Files

| File | Role | App-specific? |
|---|---|---|
| `types.ts` | The generic `ErModel` (tables, domains, relationships, lanes, architecture) | no |
| `adapter.ts` | `toErModel(payload)` — this app's `/api/data-model` → `ErModel`; derives what a payload lacks | **yes** |
| `config.ts` | Databricks products + this app's lanes (bronze · silver · gold · Lakebase serving · Lakebase app schema) | **yes** |
| `layout.ts` | Deterministic layouts for the 4 levels (one shared lanes × domain-columns grid) | no |
| `ErExplorer.tsx` | Toolbar (the app's `Button` / `Segmented`), breadcrumb, animated level changes, drawers, export | no |
| `ErCanvas.tsx` | `@xyflow/react` canvas (lazy chunk) | no |
| `exportSvg.ts` | `renderErSvg`, `svgToPngBlob`, `exportLevel` (loaded on first export) | no |
| `Drawers.tsx`, `Legend.tsx`, `paint.tsx`, `relations.ts`, `ui.tsx`, `logos/` | details, colours, drawer + canvas boundary, logos | no |

The module depends only on `react`, `framer-motion`, `lucide-react` and `@xyflow/react@12.12.1`, plus the usual
design-token utility classes (`bg-card`, `border-border`, `text-muted-foreground`, `bg-primary`, `bg-muted`, …).

## Drop it into another app

1. `npm install --save-exact @xyflow/react@12.12.1 --registry https://registry.npmjs.org/`
2. Copy this folder to `frontend/src/modules/datamodel/` (no `index.tsx`, so a module-page glob won't pick it up).
3. Replace `adapter.ts` with one for your payload (or shape your endpoint like MAPA's — see below). Keep
   `TABLE_LABELS` for nicer entity names; set lanes in `config.ts` if your layers differ.
4. Mount it:
   ```tsx
   import { ErExplorer, toErModel } from "../../modules/datamodel";
   const model = useMemo(() => toErModel(data), [data]);
   <ErExplorer model={model} sourceSlot={<SourcePill />} filePrefix="excess-inventory-transfer-data-model" dark={theme === "dark"} />
   ```
5. vitest: jsdom lacks `DOMMatrixReadOnly` (xyflow reads the zoom from it) — add the shim from
   `frontend/src/test/setup.ts`.

## Payload this app's adapter reads (`GET /api/data-model`, CONTRACT §7)

`{schemas[{name, store, full_name, comment}], tables[{name, schema, layer: bronze|silver|gold|lakebase_serving|lakebase_app, comment, primary_key, columns[{name, type, comment, pk, fk}]}], domains[{name, description, tables}], relationships[{from: "table.col", to: "table.col", label}], primary_keys{table: [cols]}, architecture{nodes[{id, label, kind: external|uc|lakebase|app|ml, lane, sublabel}], edges[{from, to, label}]}}`

Table ids are `<schema>.<table>` (`excess_inventory.*` in Unity Catalog, `excess_inventory_serving.*` synced into
Lakebase, `eit.*` the app schema). The five served gold tables exist twice, so a bare `table` reference resolves to
the copy in the same store as the other end of a relationship (else the Unity Catalog original); a domain listing a
bare gold name holds both copies. Architecture nodes without `col`/`row` are placed by the adapter: outside systems
stacked on the left, bronze → silver → gold → Lakebase serving → app on one row, the app schema under the app. The
three systems of record (SAP S/4HANA, demand planning, logistics rate card) get their landing tables, summary and
write-back facts from the adapter when the payload does not carry them.

Missing `domains` → the tables' own `domain`, else one domain per layer; missing `relationships` → column-level `fk`,
else derived from `*_id` columns that match another table's single-column key; missing `architecture` → one node per
lane plus the app and the systems whose landing tables exist; missing keys → leading `*_id` column. The UI says what
was derived.
