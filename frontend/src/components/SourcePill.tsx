import { Database, Layers, TriangleAlert } from "lucide-react";
import { ReactNode } from "react";
import { dateTime } from "../lib/format";
import type { Source } from "../lib/types";
import { Tooltip } from "./Tooltip";

/** What a page needs to say where its data came from — `useApi()` results satisfy it directly. */
export interface SourceMeta {
  source?: Source | null;
  as_of?: string | null;
  degraded_reason?: string | null;
}

const MAP: Record<Source, { label: string; cls: string; icon: ReactNode; explain: string }> = {
  lakebase: { label: "Lakebase", cls: "bg-success/10 border-success/35 text-success", icon: <Database size={13} />,
    explain: "Served from Lakebase: the workflow tables of the app schema, or the gold tables synced into the serving schema, in milliseconds." },
  warehouse: { label: "Warehouse · Unity Catalog", cls: "bg-info/10 border-info/35 text-info", icon: <Layers size={13} />,
    explain: "Served from the gold tables in Unity Catalog through the SQL warehouse." },
  synthetic: { label: "Synthetic snapshot", cls: "bg-warning/10 border-warning/40 text-warning", icon: <TriangleAlert size={13} />,
    explain: "The live store was unavailable, so the app is showing a labelled, read-only synthetic copy of the same data. Changes are disabled until it is back." },
};

/** Which tier served the page: green Lakebase, blue warehouse, amber synthetic (with the reason). */
export function SourcePill({ source, as_of, degraded_reason }: SourceMeta) {
  const key: Source | null = source ?? null;
  if (!key) return null;
  const m = MAP[key];
  const label = m.label;
  return (
    <Tooltip side="bottom" width={320} content={
      <span className="block space-y-1.5">
        <span className="block font-semibold">{label}</span>
        <span className="block text-muted-foreground">{m.explain}</span>
        {as_of && <span className="block font-mono">as of {dateTime(as_of)}</span>}
        {degraded_reason && <span className="block text-warning">Why degraded: {degraded_reason}</span>}
      </span>
    }>
      <span tabIndex={0} data-testid="source-pill" data-source={key}
        className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-ui-xs font-semibold ${m.cls}`}>
        {m.icon}
        {label}
      </span>
    </Tooltip>
  );
}
