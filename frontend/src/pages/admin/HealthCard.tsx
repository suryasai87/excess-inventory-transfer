// System health (GET /api/health, never 5xx): Lakebase, warehouse, migrations, seed counts and the runtime flags.
import { Activity, CheckCircle2, CircleAlert, Database, Layers, Sprout, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { Card } from "../../components/Card";
import { ErrorState } from "../../components/ErrorState";
import { SkeletonCard } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { useApi } from "../../hooks/useApi";
import { humanize, num } from "../../lib/format";
import type { Health } from "../../lib/types";

function Row({ icon, label, ok, children, testId }: { icon: ReactNode; label: string; ok: boolean | null; children: ReactNode; testId?: string }) {
  return (
    <li className="flex items-start gap-2.5 py-2" data-testid={testId} data-ok={ok === null ? undefined : String(ok)}>
      <span className="mt-0.5 text-muted-foreground">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-ui-sm font-semibold">
          {label}
          {ok !== null && (ok ? <CheckCircle2 size={13} className="text-success" aria-label="ok" /> : <CircleAlert size={13} className="text-destructive" aria-label="problem" />)}
        </div>
        <div className="text-ui-xs text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

const Flag = ({ on, label }: { on: boolean; label: string }) => (
  <span data-testid="health-flag" className={`inline-flex items-center gap-1 rounded-full border px-2 py-px text-ui-2xs font-semibold ${on ? "border-success/35 bg-success/10 text-success" : "border-border text-muted-foreground"}`}>
    {label}: {on ? "on" : "off"}
  </span>
);

export function HealthCard({ delay = 0 }: { delay?: number }) {
  const h = useApi<Health>("/health");
  const d = h.data;
  let body;
  if (h.loading && !d) body = <SkeletonCard lines={5} />;
  else if (!d) body = <ErrorState compact error={h.error ?? "No answer"} title="Health could not load" onRetry={h.reload} />;
  else {
    const counts = Object.entries(d.seed?.counts ?? {});
    body = (
      <>
        <ul className="divide-y divide-border/60">
          <Row icon={<Database size={15} />} label="Lakebase" ok={!!d.lakebase?.ok} testId="health-lakebase">
            {d.lakebase?.ok ? <>connected · <span className="font-mono">{d.lakebase.latency_ms === null ? "—" : `${num(d.lakebase.latency_ms, 1)} ms`}</span></> : d.lakebase?.error ?? "unreachable"}
          </Row>
          <Row icon={<Layers size={15} />} label="SQL warehouse" ok={!!d.warehouse?.ok} testId="health-warehouse">
            {d.warehouse?.ok ? "reachable (gold fallback tier)" : d.warehouse?.error ?? "unreachable — reads fall back to the shipped snapshot"}
          </Row>
          <Row icon={<Wrench size={15} />} label="Migrations" ok={!d.migrations?.error} testId="health-migrations">
            {humanize(d.migrations?.status ?? "unknown")} · {d.migrations?.applied?.length ?? 0} applied{d.migrations?.error ? ` · ${d.migrations.error}` : ""}
          </Row>
          <Row icon={<Sprout size={15} />} label="Seed" ok={null} testId="health-seed">
            {humanize(d.seed?.status ?? "unknown")}
            {counts.length > 0 && (
              <span className="mt-1 flex flex-wrap gap-1">
                {counts.map(([k, v]) => <span key={k} className="rounded bg-muted px-1.5 font-mono text-ui-2xs">{k} {num(v)}</span>)}
              </span>
            )}
          </Row>
        </ul>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Flag on={!d.kiosk} label="Writes" />
          <Flag on={d.kiosk} label="Kiosk" />
          <Flag on={d.demo_personas} label="Demo personas" />
          <Flag on={d.ai_enabled} label="AI briefs" />
        </div>
      </>
    );
  }
  return (
    <Card title="System health" icon={<Activity size={16} />} delay={delay} testId="health-card"
      subtitle={d ? `${d.app_name} · v${d.version}` : "Lakebase, warehouse, migrations and runtime flags"}
      actions={d && <StatusChip status={d.status} tone={d.status === "ok" ? "success" : "warning"} label={d.status === "ok" ? "healthy" : "degraded"} />}>
      {body}
    </Card>
  );
}
