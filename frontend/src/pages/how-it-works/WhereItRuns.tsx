import { motion } from "framer-motion";
import { ExternalLink, Server } from "lucide-react";
import { useApi } from "../../hooks/useApi";
import type { PlatformResources, ResourceGroup } from "../../lib/types";

/** Keep only well-formed groups with at least one item (the endpoint never fails, but be defensive). */
export function cleanGroups(data: PlatformResources | null | undefined): ResourceGroup[] {
  const groups = Array.isArray(data?.groups) ? data!.groups : [];
  return groups
    .filter((g): g is ResourceGroup => !!g && typeof g.title === "string")
    .map((g) => ({ title: g.title, items: (Array.isArray(g.items) ? g.items : []).filter((it) => !!it && typeof it.label === "string" && it.value !== undefined && it.value !== null && String(it.value) !== "") }))
    .filter((g) => g.items.length > 0);
}

/**
 * "Where it runs": deep links to every workspace resource this deployment uses (GET /api/platform/resources).
 * Renders nothing while loading, when empty, or when the call fails — it must never break the page.
 */
export function WhereItRuns() {
  const r = useApi<PlatformResources>("/platform/resources");
  const groups = r.error ? [] : cleanGroups(r.data);
  if (!groups.length) return null;
  return (
    <motion.section aria-label="Where it runs" data-testid="where-it-runs"
      initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease: "easeOut" }}
      className="glass rounded-xl p-4">
      <h2 className="flex items-center gap-2 text-ui-md font-bold"><Server size={16} className="text-primary" /> Where it runs</h2>
      <p className="mt-0.5 text-ui-xs text-muted-foreground">Deep links into this workspace — opening one uses your own permissions.</p>
      <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((g, gi) => (
          <motion.div key={`${g.title}-${gi}`} className="rounded-lg border border-border/80 bg-card/40 px-3 py-2.5"
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: 0.05 * gi }}>
            <div className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">{g.title}</div>
            <ul className="mt-1.5 space-y-1">
              {g.items.map((it, ii) => (
                <li key={`${it.label}-${it.value}-${ii}`} className="flex items-baseline justify-between gap-3 text-ui-xs">
                  <span className="shrink-0 text-muted-foreground">{it.label}</span>
                  {it.url ? (
                    <a href={it.url} target="_blank" rel="noreferrer" title={it.url} data-testid="resource-link"
                      className="inline-flex min-w-0 items-center gap-1 font-mono text-ui-2xs text-primary hover:underline">
                      <span className="truncate">{String(it.value)}</span>
                      <ExternalLink size={11} className="shrink-0" aria-hidden="true" />
                    </a>
                  ) : (
                    <span className="min-w-0 truncate font-mono text-ui-2xs" data-testid="resource-value">{String(it.value)}</span>
                  )}
                </li>
              ))}
            </ul>
          </motion.div>
        ))}
      </div>
    </motion.section>
  );
}
