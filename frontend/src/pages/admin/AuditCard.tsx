// Audit trail (GET /audit, admin / coordinator): every governed write with actor, reason and before / after.
import { ChevronDown, ChevronRight, ScrollText } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { Card } from "../../components/Card";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { SkeletonCard } from "../../components/Skeleton";
import { SourcePill } from "../../components/SourcePill";
import { useAppState } from "../../context/AppState";
import { useApi } from "../../hooks/useApi";
import { withQuery } from "../../lib/api";
import { dateTime, humanize } from "../../lib/format";
import type { AuditRow } from "../../lib/types";
import { INPUT, ReadOnlyNote } from "../routing/govern-ui";

const json = (v: unknown) => (v === null || v === undefined ? "—" : JSON.stringify(v, null, 2));

export function AuditCard({ delay = 0 }: { delay?: number }) {
  const { me, identityKey } = useAppState();
  const [entity, setEntity] = useState("");
  const [open, setOpen] = useState<Set<number>>(new Set());
  const audit = useApi<AuditRow[]>(me ? withQuery("/audit", { limit: 200, entity_type: entity || null }) : null, [identityKey]);
  const forbidden = audit.error?.status === 403;
  const rows = Array.isArray(audit.data) ? audit.data : [];
  // the entity filter lists the types seen in the unfiltered trail (kept while a filter is on)
  const [types, setTypes] = useState<string[]>([]);
  useEffect(() => {
    if (entity || !Array.isArray(audit.data)) return;
    const t = [...new Set(audit.data.map((r) => r.entity_type))].sort();
    setTypes((cur) => (cur.join() === t.join() ? cur : t));
  }, [audit.data, entity]);
  const toggle = (id: number) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  let body;
  if (!me || (audit.loading && !audit.data)) body = <SkeletonCard lines={5} />;
  else if (forbidden) body = <ReadOnlyNote testId="audit-read-only">The audit trail is for app admins and coordinators. Every change you make is still recorded in it.</ReadOnlyNote>;
  else if (audit.error && !audit.data) body = <ErrorState compact error={audit.error} title="The audit trail could not load" onRetry={audit.reload} />;
  else if (!rows.length) body = <EmptyState compact title="No audit rows" message={entity ? "Nothing recorded for this entity type." : "Governed writes appear here as they happen."} />;
  else {
    body = (
      <div className="max-h-[520px] overflow-auto rounded-lg border border-border/80">
        <table className="w-full border-collapse text-ui-xs" aria-label="Audit trail">
          <thead className="sticky top-0 z-[1] bg-card/95 backdrop-blur">
            <tr className="text-left text-ui-2xs uppercase tracking-wide text-muted-foreground">
              <th className="w-8 px-2 py-1.5"><span className="sr-only">Details</span></th>
              <th className="px-2 py-1.5 font-bold">Time</th><th className="px-2 py-1.5 font-bold">Actor</th><th className="px-2 py-1.5 font-bold">Action</th>
              <th className="px-2 py-1.5 font-bold">Entity</th><th className="px-2 py-1.5 font-bold">Reason</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const isOpen = open.has(r.audit_id);
              return (
                <Fragment key={r.audit_id}>
                  <tr className="border-t border-border/50 align-top" data-testid="audit-row">
                    <td className="px-2 py-1.5">
                      <button type="button" onClick={() => toggle(r.audit_id)} aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} before and after of audit ${r.audit_id}`}
                        className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground">
                        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-ui-2xs">{dateTime(r.occurred_at)}</td>
                    <td className="max-w-[14rem] truncate px-2 py-1.5 font-mono text-ui-2xs" title={r.actor}>{r.actor}</td>
                    <td className="px-2 py-1.5 font-semibold">{humanize(r.action.replace(/\./g, "_"))}</td>
                    <td className="px-2 py-1.5"><span className="text-muted-foreground">{r.entity_type}</span> <span className="font-mono">{r.entity_id}</span></td>
                    <td className="px-2 py-1.5 text-muted-foreground">{r.reason || "—"}</td>
                  </tr>
                  {isOpen && (
                    <tr className="bg-muted/30" data-testid="audit-detail">
                      <td />
                      <td colSpan={5} className="px-2 pb-2">
                        <div className="grid gap-2 md:grid-cols-2">
                          <div><div className="mb-0.5 text-ui-2xs font-bold uppercase text-muted-foreground">Before</div>
                            <pre className="max-h-56 overflow-auto rounded-md border border-border bg-background/70 p-2 font-mono text-ui-2xs">{json(r.before_value)}</pre></div>
                          <div><div className="mb-0.5 text-ui-2xs font-bold uppercase text-muted-foreground">After</div>
                            <pre className="max-h-56 overflow-auto rounded-md border border-border bg-background/70 p-2 font-mono text-ui-2xs">{json(r.after_value)}</pre></div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <Card title="Audit trail" icon={<ScrollText size={16} />} delay={delay} testId="audit-card"
      subtitle="Append-only: rule edits, applied fixes, role grants, directory changes and resets, each with its reason."
      actions={!forbidden && (
        <>
          <SourcePill source={audit.source} as_of={audit.as_of} degraded_reason={audit.degraded_reason} />
          <label className="inline-flex items-center gap-1.5 text-ui-xs">
            <span className="text-muted-foreground">Entity</span>
            <select value={entity} onChange={(e) => setEntity(e.target.value)} className={`${INPUT} w-40 py-1 text-ui-xs`} aria-label="Filter by entity type">
              <option value="">All</option>
              {types.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
        </>
      )}>
      {body}
    </Card>
  );
}
