// Insights: what the engine sees wrong with the rules today (inactive / away approvers, gaps, ambiguity, repeated
// manual reroutes), each with a proposed fix a human applies (reason required, versioned, audited); the legacy
// misroute causes this engine removes; and the recent reroutes, automatic vs manual.
import { ArrowRight, CheckCircle2, Lightbulb, Wand2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AXIS, GRID, TOOLTIP } from "../../components/chartTheme";
import { Card } from "../../components/Card";
import { PersonChip, StageBadge, STAGE_COLOR, STAGE_SHORT } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { StatusChip } from "../../components/StatusChip";
import { Button, Segmented } from "../../components/ui";
import { ApiError, apiPost } from "../../lib/api";
import { ago, dateTime, humanize, num, pct } from "../../lib/format";
import type { Insight, MisrouteCause, RerouteEvent, RoutingRule } from "../../lib/types";
import { Dialog, FormError, ReadOnlyNote, ReasonField } from "./govern-ui";
import { SEVERITY_RANK, SEVERITY_TONE } from "./routing-meta";

export interface InsightsData { insights: Insight[]; reroutes: RerouteEvent[]; legacy_causes: MisrouteCause[] }

const KIND_LABEL: Record<Insight["kind"], string> = {
  INACTIVE_APPROVER: "Inactive approver", OUT_OF_OFFICE: "Out of office", ROUTING_GAP: "Routing gap",
  AMBIGUOUS_RULES: "Ambiguous rules", REPEATED_REROUTE: "Repeated reroute",
};
const ACTION_LABEL = { update_rule: "Update rule", create_rule: "Create rule", deactivate_rule: "Deactivate rule" } as const;

/** What replaced each legacy misroute cause. */
const HANDLED_BY: Record<string, string> = {
  WRONG_FRANCHISE_OWNER: "Franchise × region rules route to the P&L owner",
  WRONG_REGION: "Source / destination region on every rule",
  APPROVER_CHANGED_ROLE: "Inactive approver → backup, plus a rule-fix insight",
  OUT_OF_OFFICE: "Out of office → delegate (else backup, else CoE queue)",
  VALUE_THRESHOLD: "Value bands at a higher priority (e.g. VP Finance above a threshold)",
};

function ChangeChips({ changes }: { changes: Partial<RoutingRule> | undefined }) {
  const entries = Object.entries(changes ?? {}).filter(([k]) => k !== "approver");
  if (!entries.length) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      {entries.map(([k, v]) => (
        <span key={k} className="rounded border border-border bg-background/60 px-1.5 font-mono text-ui-2xs">
          {k} = {v === null ? "null" : typeof v === "object" ? JSON.stringify(v) : String(v)}
        </span>
      ))}
    </span>
  );
}

function InsightCard({ insight, canApply, onApply, delay }: { insight: Insight; canApply: boolean; onApply: (i: Insight) => void; delay: number }) {
  const s = insight.suggestion;
  return (
    <Card delay={delay} testId="insight-card" hover
      title={<span className="inline-flex flex-wrap items-center gap-2">
        <StatusChip status={insight.severity} tone={SEVERITY_TONE[insight.severity]} label={insight.severity} />
        <StageBadge stage={insight.stage} />
        <span>{insight.title}</span>
      </span>}
      subtitle={KIND_LABEL[insight.kind] ?? humanize(insight.kind)}>
      <p className="text-ui-sm leading-relaxed text-muted-foreground">{insight.detail}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-ui-xs">
        {insight.rule_ids.length > 0 && (
          <span className="inline-flex flex-wrap items-center gap-1"><span className="text-muted-foreground">Rules</span>
            {insight.rule_ids.map((r) => <span key={r} className="rounded bg-muted px-1.5 font-mono text-ui-2xs font-semibold">{r}</span>)}
          </span>
        )}
        <span className="inline-flex flex-wrap items-center gap-1" data-testid="affected-requests">
          <span className="text-muted-foreground">Open requests affected</span>
          {insight.affected_open_requests.length === 0 ? <span className="text-muted-foreground">none right now</span>
            : insight.affected_open_requests.map((id) => <Link key={id} to={`/requests/${id}`} className="font-mono font-semibold text-primary hover:underline">{id}</Link>)}
        </span>
      </div>
      {s ? (
        <div className="mt-3 flex flex-wrap items-start justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5" data-testid="insight-suggestion">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-ui-2xs font-bold uppercase tracking-wide text-primary"><Lightbulb size={12} /> Proposed fix · {ACTION_LABEL[s.action]}{s.rule_id ? ` ${s.rule_id}` : ""}</div>
            <p className="mt-0.5 text-ui-sm">{s.summary}</p>
            <ChangeChips changes={s.action === "create_rule" ? s.rule : s.changes} />
          </div>
          {canApply && <Button size="sm" variant="primary" icon={<Wand2 size={13} />} onClick={() => onApply(insight)} data-testid="apply-fix">Apply fix</Button>}
        </div>
      ) : (
        <p className="mt-3 text-ui-xs text-muted-foreground">Informational — the engine already routes around it; no rule change is proposed.</p>
      )}
    </Card>
  );
}

function ApplyDialog({ insight, onClose, onDone }: { insight: Insight | null; onClose: () => void; onDone: (msg: string, resolved: boolean) => void }) {
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!insight) return null;
  const submit = async () => {
    setTried(true);
    if (!reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiPost<{ applied: RoutingRule; insight_id: string }>("/routing/insights/apply", { insight_id: insight.insight_id, reason: reason.trim() });
      onDone(`Applied: ${r.applied?.rule_id ?? insight.suggestion?.rule_id ?? "rule"} is now v${r.applied?.version ?? "?"}.`, false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) onDone("Already resolved — someone fixed this or the data changed. The insights are refreshed.", true);
      else setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} testId="apply-dialog" title="Apply the proposed fix?"
      subtitle={`${insight.title} · this is a governed rule change: a new rule version, your reason and an audit row.`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon={<Wand2 size={14} />} disabled={busy} onClick={() => void submit()} data-testid="apply-confirm">{busy ? "Applying…" : "Apply fix"}</Button></>}>
      <p className="mb-3 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-ui-sm">{insight.suggestion?.summary}</p>
      <ReasonField value={reason} onChange={setReason} showError={tried} placeholder="e.g. Confirmed with the franchise controller" />
      <div className="mt-3"><FormError error={error} /></div>
    </Dialog>
  );
}

function CausesChart({ causes }: { causes: MisrouteCause[] }) {
  const rows = [...causes].sort((a, b) => b.share - a.share).map((c) => ({
    key: `${STAGE_SHORT[c.stage] ?? c.stage} · ${humanize(c.cause)}`, share: Math.round(c.share * 1000) / 10, delay: c.avg_delay_days, stage: c.stage,
  }));
  const total = causes.reduce((n, c) => n + c.misroutes, 0);
  const avgDelay = total ? causes.reduce((n, c) => n + c.misroutes * c.avg_delay_days, 0) / total : null;
  return (
    <Card title="Legacy misroute causes — the baseline this engine removes" delay={1} testId="legacy-causes"
      subtitle="18 months of email-era transfers (gold_misroute_causes): share of all misroutes and the average days each one cost."
      actions={<span className="font-mono text-ui-xs text-muted-foreground" data-testid="legacy-summary">{num(total)} misroutes · {avgDelay === null ? "—" : `${avgDelay.toFixed(1)} d`} lost each</span>}>
      {rows.length === 0 ? <EmptyState compact title="No legacy baseline" message="The baseline tables are not available right now." /> : (
        <>
          <div style={{ width: "100%", height: Math.max(180, rows.length * 34 + 60) }} data-testid="causes-chart">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 8 }} barGap={2}>
                <CartesianGrid {...GRID} vertical horizontal={false} />
                <XAxis xAxisId="share" type="number" {...AXIS} tickFormatter={(v) => `${v}%`} />
                <XAxis xAxisId="delay" type="number" orientation="top" {...AXIS} tickFormatter={(v) => `${v} d`} />
                <YAxis type="category" dataKey="key" {...AXIS} width={190} />
                <Tooltip {...TOOLTIP} cursor={{ fill: "hsl(var(--muted-foreground) / 0.08)" }}
                  formatter={(v, name) => (name === "share" ? [`${v}%`, "Share of misroutes"] : [`${Number(v).toFixed(1)} d`, "Avg delay per misroute"])} />
                <Legend wrapperStyle={{ fontSize: 11 }} formatter={(v) => (v === "share" ? "Share of misroutes (bottom axis)" : "Avg days lost (top axis)")} />
                <Bar xAxisId="share" dataKey="share" radius={[0, 4, 4, 0]} barSize={12} isAnimationActive={false}>
                  {rows.map((r) => <Cell key={r.key} fill={STAGE_COLOR[r.stage] ?? "hsl(var(--primary))"} />)}
                </Bar>
                <Bar xAxisId="delay" dataKey="delay" radius={[0, 4, 4, 0]} barSize={6} fill="hsl(var(--muted-foreground) / 0.55)" isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <table className="mt-3 w-full text-ui-xs" aria-label="Legacy misroute causes and what handles them now">
            <thead><tr className="text-left text-ui-2xs uppercase tracking-wide text-muted-foreground">
              <th className="py-1 pr-2 font-semibold">Stage</th><th className="py-1 pr-2 font-semibold">Cause</th><th className="py-1 pr-2 text-right font-semibold">Share</th>
              <th className="py-1 pr-2 text-right font-semibold">Avg delay</th><th className="py-1 font-semibold">Now handled by</th>
            </tr></thead>
            <tbody>
              {[...causes].sort((a, b) => b.share - a.share).map((c) => (
                <tr key={`${c.stage}-${c.cause}`} className="border-t border-border/50" data-testid="cause-row">
                  <td className="py-1 pr-2"><StageBadge stage={c.stage} /></td>
                  <td className="py-1 pr-2 font-semibold">{humanize(c.cause)}</td>
                  <td className="py-1 pr-2 text-right font-mono">{pct(c.share)}</td>
                  <td className="py-1 pr-2 text-right font-mono">{c.avg_delay_days.toFixed(1)} d</td>
                  <td className="py-1 text-muted-foreground">{HANDLED_BY[c.cause] ?? "Reroute with a reason code; repeated reroutes become rule fixes"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Card>
  );
}

type RerouteFilter = "all" | "auto" | "manual";
function Reroutes({ reroutes }: { reroutes: RerouteEvent[] }) {
  const [f, setF] = useState<RerouteFilter>("all");
  const rows = [...reroutes].sort((a, b) => b.created_at.localeCompare(a.created_at)).filter((r) => f === "all" || (f === "auto" ? r.auto : !r.auto));
  const autoN = reroutes.filter((r) => r.auto).length;
  return (
    <Card title="Recent reroutes" delay={2} testId="reroutes"
      subtitle={`${autoN} corrected automatically by the engine at routing time · ${reroutes.length - autoN} moved by hand (two by hand from the same rule to the same person become an insight).`}
      actions={<Segmented<RerouteFilter> label="Reroute kind" size="sm" value={f} onChange={setF}
        options={[{ value: "all", label: "All" }, { value: "auto", label: "Automatic" }, { value: "manual", label: "Manual" }]} />}>
      {rows.length === 0 ? <EmptyState compact title="No reroutes" message="Nothing has been rerouted in this view." /> : (
        <ul className="divide-y divide-border/60" data-testid="reroute-list">
          {rows.slice(0, 25).map((r) => (
            <li key={r.reroute_id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2" data-testid="reroute-row" data-auto={r.auto ? "true" : "false"}>
              <StatusChip status={r.auto ? "AUTO" : "MANUAL"} tone={r.auto ? "success" : "warning"} label={r.auto ? "Auto · engine" : "Manual"} />
              <StageBadge stage={r.stage} />
              <Link to={`/requests/${r.request_id}`} className="font-mono text-ui-xs font-semibold text-primary hover:underline">{r.request_id}</Link>
              <span className="inline-flex min-w-0 items-center gap-1.5"><PersonChip person={r.from} size={20} /><ArrowRight size={12} className="text-muted-foreground" /><PersonChip person={r.to} size={20} /></span>
              <span className="text-ui-xs"><b>{humanize(r.reason_code)}</b>{r.reason_text ? <span className="text-muted-foreground"> · {r.reason_text}</span> : null}</span>
              <span className="ml-auto whitespace-nowrap text-ui-2xs text-muted-foreground" title={dateTime(r.created_at)}>
                {r.rule_id && <span className="mr-2 font-mono">{r.rule_id}</span>}{ago(r.created_at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function InsightsTab({ data, readOnly, onApplied }: { data: InsightsData; readOnly: string | null; onApplied: () => void }) {
  const [applying, setApplying] = useState<Insight | null>(null);
  const [done, setDone] = useState<{ text: string; resolved: boolean } | null>(null);
  const insights = [...(data.insights ?? [])].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.insight_id.localeCompare(b.insight_id));
  const fixable = insights.filter((i) => i.suggestion).length;
  return (
    <div className="space-y-4" data-testid="insights-tab">
      <p className="text-ui-sm text-muted-foreground">
        Recomputed on every visit from the rules, the people directory, open steps and the reroute log. {insights.length} findings, {fixable} with a proposed fix — a person approves every rule change.
      </p>
      {readOnly && <ReadOnlyNote>{readOnly}</ReadOnlyNote>}
      {done && (
        <div role="status" data-testid="apply-result" className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-ui-xs font-semibold ${done.resolved ? "border-warning/40 bg-warning/10 text-warning" : "border-success/35 bg-success/10 text-success"}`}>
          <CheckCircle2 size={14} /> {done.text}
        </div>
      )}
      {insights.length === 0 ? <EmptyState title="No routing issues found" message="Every combination routes to an active, in-office approver through exactly one best rule." />
        : <div className="grid gap-3 xl:grid-cols-2">{insights.map((i, k) => <InsightCard key={i.insight_id} insight={i} delay={k} canApply={readOnly === null} onApply={(x) => { setDone(null); setApplying(x); }} />)}</div>}
      <div className="grid gap-4 xl:grid-cols-[1.15fr_1fr]">
        <CausesChart causes={data.legacy_causes ?? []} />
        <Reroutes reroutes={data.reroutes ?? []} />
      </div>
      <ApplyDialog key={applying?.insight_id ?? "none"} insight={applying} onClose={() => setApplying(null)}
        onDone={(text, resolved) => { setApplying(null); setDone({ text, resolved }); onApplied(); }} />
    </div>
  );
}
