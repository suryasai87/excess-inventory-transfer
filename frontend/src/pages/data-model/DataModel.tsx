import { motion } from "framer-motion";
import { Database, Search } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { Card } from "../../components/Card";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { ErrorState } from "../../components/ErrorState";
import { PageHeader } from "../../components/PageHeader";
import { Skeleton } from "../../components/Skeleton";
import type { SourceMeta } from "../../components/SourcePill";
import { useAppState } from "../../context/AppState";
import { useApi } from "../../hooks/useApi";
import { toErModel } from "../../modules/datamodel/adapter";
import { TableDrawer } from "../../modules/datamodel/Drawers";
import { lanePaint } from "../../modules/datamodel/paint";
import type { ErLane, ErModel, ErTable } from "../../modules/datamodel/types";
import type { Source } from "../../lib/types";

// The explorer (and, inside it, the React Flow canvas) is its own lazy chunk.
const ErExplorer = lazy(() => import("../../modules/datamodel/ErExplorer"));

const FILE_PREFIX = "excess-inventory-transfer-data-model";
const SOURCES: Source[] = ["lakebase", "warehouse", "synthetic"];

/** The envelope's source, else a `source` the payload carries itself (the data model may not be enveloped). */
function metaOf(api: SourceMeta, data: unknown): SourceMeta | null {
  if (api.source) return api;
  const d = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  return typeof d.source === "string" && SOURCES.includes(d.source as Source)
    ? { source: d.source as Source, as_of: typeof d.as_of === "string" ? d.as_of : null, degraded_reason: typeof d.degraded_reason === "string" ? d.degraded_reason : null }
    : null;
}

function LayerChip({ lane, dark }: { lane: ErLane | undefined; dark: boolean }) {
  if (!lane) return null;
  const p = lanePaint(lane.hue, lane.sat, dark);
  return (
    <span data-testid="layer-chip" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-px text-ui-2xs font-semibold"
      style={{ borderColor: p.border, background: p.bg, color: p.title }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: p.accent }} aria-hidden />
      {lane.title}
    </span>
  );
}

function matches(t: ErTable, q: string): boolean {
  if (!q) return true;
  const s = q.toLowerCase();
  return t.name.toLowerCase().includes(s) || t.label.toLowerCase().includes(s) || t.comment.toLowerCase().includes(s)
    || t.columns.some((c) => c.name.toLowerCase().includes(s));
}

/** Compact per-domain table list under the explorer: name, layer, column count, comment. A row opens the table drawer. */
function TableList({ model, dark, onOpen }: { model: ErModel; dark: boolean; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const byId = useMemo(() => new Map(model.tables.map((t) => [t.id, t])), [model]);
  const groups = model.domains
    .map((d) => ({ d, tables: d.tables.map((id) => byId.get(id)).filter((t): t is ErTable => !!t && matches(t, q.trim())) }))
    .filter((g) => g.tables.length > 0);
  const shown = groups.reduce((n, g) => n + g.tables.length, 0);
  return (
    <Card title="Tables by domain" icon={<Database size={16} />} delay={2} testId="table-list"
      subtitle={`${model.tables.length} tables in ${model.domains.length} domains · Unity Catalog comments are the descriptions, so this list, the diagram and the warehouse read the same text.`}
      actions={
        <label className="relative inline-flex items-center">
          <span className="sr-only">Filter tables and columns</span>
          <Search size={13} className="pointer-events-none absolute left-2 text-muted-foreground" aria-hidden />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter tables or columns…"
            className="w-56 rounded-lg border border-border bg-background/60 py-1 pl-7 pr-2 text-ui-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" />
        </label>
      }>
      {shown === 0 ? (
        <EmptyState compact title="No table matches" message={`Nothing named or described like “${q}”.`} />
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {groups.map(({ d, tables }, i) => (
            <motion.section key={d.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: Math.min(i, 8) * 0.04 }}
              className="min-w-0 rounded-lg border border-border/80 bg-background/30" data-testid={`domain-${d.id}`} aria-label={d.name}>
              <header className="border-b border-border/70 px-3 py-2">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-ui-sm font-bold">{d.name}</h3>
                  <span className="font-mono text-ui-2xs text-muted-foreground">{tables.length} {tables.length === 1 ? "table" : "tables"}</span>
                </div>
                {d.summary && <p className="mt-0.5 text-ui-2xs leading-relaxed text-muted-foreground">{d.summary}</p>}
              </header>
              <table className="w-full text-ui-xs" aria-label={`Tables in ${d.name}`}>
                <thead className="sr-only"><tr><th>Table</th><th>Layer</th><th>Columns</th><th>Comment</th></tr></thead>
                <tbody>
                  {tables.map((t) => (
                    <tr key={t.id} tabIndex={0} data-testid="table-row" onClick={() => onOpen(t.id)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(t.id); }}
                      className="cursor-pointer border-b border-border/40 align-top last:border-0 hover:bg-accent/50 focus-visible:bg-accent/50" title={t.fullName}>
                      <td className="max-w-[15rem] px-3 py-1.5">
                        <span className="block truncate font-mono font-semibold">{t.name}</span>
                        <span className="block truncate text-ui-2xs text-muted-foreground">{t.label}</span>
                      </td>
                      <td className="px-2 py-1.5"><LayerChip lane={model.lanes.find((l) => l.id === t.lane)} dark={dark} /></td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-muted-foreground" data-testid="column-count">{t.columns.length} cols</td>
                      <td className="px-3 py-1.5 text-muted-foreground"><span className="line-clamp-2">{t.comment || "—"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </motion.section>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function DataModel() {
  const { theme } = useAppState();
  const dark = theme === "dark";
  const api = useApi<unknown>("/data-model");
  const model = useMemo(() => (api.data === null ? null : toErModel(api.data)), [api.data]);
  const meta = metaOf(api, api.data);
  const [drawer, setDrawer] = useState<string | null>(null);

  let body;
  if (api.error && !model) {
    body = <ErrorState error={api.error} title="The data model could not load" onRetry={api.reload} />;
  } else if (!model) {
    body = (
      <div className="space-y-3" role="status" aria-label="Loading the data model…">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-[min(70vh,760px)] w-full rounded-xl" />
      </div>
    );
  } else if (model.tables.length === 0) {
    body = <EmptyState title="No tables in the data model" message="The data-model endpoint answered without any tables. The page fills in as soon as it lists them." />;
  } else {
    body = (
      <>
        <Card delay={1} testId="er-card" bodyClassName="p-3">
          <ErrorBoundary label="The data-model explorer" resetKey={model}>
            <Suspense fallback={<div role="status" aria-label="Loading the diagram…"><Skeleton className="h-[min(70vh,760px)] w-full rounded-xl" /></div>}>
              <ErExplorer model={model} dark={dark} filePrefix={FILE_PREFIX} sourceSlot={
                <span className="hidden font-mono text-ui-2xs text-muted-foreground lg:inline" data-testid="er-counts">
                  {model.tables.length} tables · {model.domains.length} domains · {model.relationships.length} relationships
                </span>
              } />
            </Suspense>
          </ErrorBoundary>
        </Card>
        <TableList model={model} dark={dark} onOpen={setDrawer} />
        <TableDrawer tableId={drawer} model={model} onClose={() => setDrawer(null)} onOpen={setDrawer} />
      </>
    );
  }

  return (
    <div className="space-y-4" data-testid="data-model-page">
      <PageHeader title="Data Model" icon={<Database size={18} />} eyebrow="Govern" meta={meta}
        why="Every table behind a transfer, from the systems of record outside the boundary through Unity Catalog bronze → silver → gold to the Lakebase serving copies and the workflow schema the app owns — zoom from architecture down to columns." />
      {body}
    </div>
  );
}
