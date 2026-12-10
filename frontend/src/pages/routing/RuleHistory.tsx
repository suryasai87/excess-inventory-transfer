// Version history of one routing rule (append-only routing_rule_version): who, when, why and what changed.
import { History } from "lucide-react";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { SkeletonCard } from "../../components/Skeleton";
import { SourcePill } from "../../components/SourcePill";
import { useApi } from "../../hooks/useApi";
import { dateTime, usd } from "../../lib/format";
import type { RoutingRule, RuleVersion } from "../../lib/types";
import { Dialog } from "./govern-ui";

const FIELDS: { key: keyof RoutingRule; label: string }[] = [
  { key: "stage", label: "Stage" }, { key: "franchise", label: "Franchise" }, { key: "source_region", label: "Source region" },
  { key: "dest_region", label: "Destination region" }, { key: "min_value_usd", label: "Minimum value" }, { key: "max_value_usd", label: "Maximum value" },
  { key: "approver_email", label: "Approver" }, { key: "backup_email", label: "Backup" }, { key: "sla_hours", label: "SLA (h)" },
  { key: "priority", label: "Priority" }, { key: "active", label: "Active" }, { key: "notes", label: "Notes" },
];

function show(key: keyof RoutingRule, v: unknown): string {
  if (v === null || v === undefined || v === "") return key === "max_value_usd" ? "no upper bound" : "—";
  if (key === "min_value_usd" || key === "max_value_usd") return typeof v === "number" ? usd(v, true) : String(v);
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v);
}

export interface FieldChange { field: string; label: string; from: string; to: string }

/** Fields that differ between two snapshots (only fields present in the newer one count). */
export function diffSnapshots(prev: Partial<RoutingRule> | null, cur: Partial<RoutingRule>): FieldChange[] {
  if (!prev) return [];
  const out: FieldChange[] = [];
  for (const f of FIELDS) {
    if (!(f.key in cur)) continue;
    const a = prev[f.key] ?? null, b = cur[f.key] ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ field: f.key, label: f.label, from: show(f.key, a), to: show(f.key, b) });
  }
  return out;
}

export function RuleHistory({ ruleId, onClose }: { ruleId: string | null; onClose: () => void }) {
  const h = useApi<RuleVersion[]>(ruleId ? `/routing/rules/${encodeURIComponent(ruleId)}/history` : null);
  const versions = [...(Array.isArray(h.data) ? h.data : [])].sort((a, b) => a.version - b.version);
  const rows = versions.map((v, i) => ({ v, changes: diffSnapshots(i > 0 ? versions[i - 1].snapshot ?? {} : null, v.snapshot ?? {}) })).reverse();
  return (
    <Dialog open={!!ruleId} onClose={onClose} width={680} testId="rule-history"
      title={<span className="inline-flex items-center gap-2"><History size={16} className="text-primary" /> History of <span className="font-mono">{ruleId}</span></span>}
      subtitle="Append-only: every save writes a new version with who, when and why. Nothing is overwritten.">
      <div className="mb-3 flex justify-end"><SourcePill source={h.source} as_of={h.as_of} degraded_reason={h.degraded_reason} /></div>
      {h.loading && !h.data ? <SkeletonCard lines={5} />
        : h.error && !h.data ? <ErrorState compact error={h.error} title="The history could not load" onRetry={h.reload} />
        : rows.length === 0 ? <EmptyState compact title="No versions recorded" message="This rule has no recorded versions yet." />
        : (
          <ol className="relative space-y-3 border-l border-border pl-4" data-testid="rule-versions">
            {rows.map(({ v, changes }, i) => (
              <li key={v.version} className="relative" data-testid="rule-version">
                <span className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-card ${i === 0 ? "bg-primary" : "bg-muted-foreground/60"}`} aria-hidden="true" />
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="font-mono text-ui-sm font-bold">v{v.version}</span>
                  {i === 0 && <span className="rounded bg-primary/12 px-1.5 text-ui-2xs font-bold uppercase text-primary">current</span>}
                  <span className="text-ui-xs text-muted-foreground">{dateTime(v.changed_at)}</span>
                  <span className="text-ui-xs">by <b>{v.changed_by}</b>{v.real_user && v.real_user !== v.changed_by && <span className="text-muted-foreground"> (signed in as {v.real_user})</span>}</span>
                </div>
                <p className="mt-0.5 text-ui-sm"><span className="text-muted-foreground">Reason: </span>{v.reason || "—"}</p>
                {v.version === versions[0]?.version && changes.length === 0 ? (
                  <p className="mt-1 text-ui-xs text-muted-foreground">First recorded version{v.snapshot?.approver_email ? <> · approver <span className="font-mono">{v.snapshot.approver_email}</span></> : null}.</p>
                ) : changes.length === 0 ? (
                  <p className="mt-1 text-ui-xs text-muted-foreground">No field changes recorded.</p>
                ) : (
                  <table className="mt-1.5 w-full text-ui-xs" aria-label={`Changes in version ${v.version}`}>
                    <tbody>
                      {changes.map((c) => (
                        <tr key={c.field} className="border-t border-border/50 align-top" data-testid="rule-change">
                          <td className="w-36 py-1 pr-2 font-semibold text-muted-foreground">{c.label}</td>
                          <td className="py-1 pr-2 font-mono text-destructive line-through decoration-destructive/50">{c.from}</td>
                          <td className="py-1 font-mono text-success">{c.to}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </li>
            ))}
          </ol>
        )}
    </Dialog>
  );
}
