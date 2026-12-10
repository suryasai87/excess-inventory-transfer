// "Who approves this?" — run the routing engine on a hypothetical request (POST /routing/preview, read-only) and
// show the three decisions: assignee, how they were chosen, the rule, SLA, warnings, the plain-language reason and
// every candidate rule ranked the way the engine ranks them.
import { motion } from "framer-motion";
import { Crown, Play, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Card } from "../../components/Card";
import { PersonChip, StageBadge, STAGES } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { Button } from "../../components/ui";
import { apiPost } from "../../lib/api";
import { usd } from "../../lib/format";
import type { RouteDecision, RoutingRule, Source } from "../../lib/types";
import type { CoverageMap, Probe } from "./CoverageTab";
import { Field, FormError, INPUT, localPart, usePeopleIndex } from "./govern-ui";
import { FLAG_META, FlagBadge, ViaChip } from "./routing-meta";

export interface TesterInput { franchise: string; source_region: string; dest_region: string; value_usd: number }
interface Preview { decisions: RouteDecision[]; source: Source | "lakebase" | "synthetic" }

/** A coverage cell → tester inputs (Finance probes the source region, Trade and IBP the destination). */
export function probeToInput(p: Probe, franchises: string[], regions: string[]): TesterInput {
  const other = (r: string) => regions.find((x) => x !== r) ?? r;
  const franchise = p.franchise === "*" ? franchises[0] ?? "" : p.franchise;
  return p.stage === "FINANCE"
    ? { franchise, source_region: p.region, dest_region: other(p.region), value_usd: 100_000 }
    : { franchise, source_region: other(p.region), dest_region: p.region, value_usd: 100_000 };
}

function DecisionCard({ d, delay }: { d: RouteDecision; delay: number }) {
  const people = usePeopleIndex();
  const p = people.get(d.assignee_email);
  const person = { email: d.assignee_email, display_name: d.assignee_name || p?.display_name || localPart(d.assignee_email), title: p?.title, avatar_hue: p?.avatar_hue };
  const candidates = [...(d.candidates ?? [])];
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: delay * 0.06 }}
      className="glass flex min-w-0 flex-col gap-3 rounded-xl p-4" data-testid="decision-card" data-stage={d.stage}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2"><StageBadge stage={d.stage} short={false} /><span className="font-mono text-ui-2xs text-muted-foreground">step {d.seq}</span></span>
        <ViaChip via={d.assigned_via} />
      </div>
      <PersonChip person={person} size={34} showTitle />
      <dl className="grid grid-cols-2 gap-2 text-ui-xs">
        <div><dt className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Rule</dt>
          <dd className="font-mono font-semibold">{d.rule_id ? `${d.rule_id}${d.rule_version ? ` · v${d.rule_version}` : ""}` : "none (fallback)"}</dd></div>
        <div><dt className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">SLA</dt><dd className="font-mono font-semibold">{d.sla_hours} h</dd></div>
      </dl>
      <p className="rounded-lg border-l-2 border-primary/60 bg-primary/5 px-3 py-2 text-ui-sm leading-relaxed" data-testid="decision-explanation">{d.explanation}</p>
      {d.warnings.length > 0 && (
        <ul className="space-y-1.5" aria-label="Warnings">
          {d.warnings.map((w) => (
            <li key={w.code + w.message} className="flex items-start gap-2 text-ui-xs"><FlagBadge code={w.code} /><span className="text-muted-foreground">{w.message || FLAG_META[w.code]?.explain}</span></li>
          ))}
        </ul>
      )}
      <div>
        <div className="mb-1 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Candidate rules (priority ↑, specificity ↓, id)</div>
        {candidates.length === 0 ? <p className="text-ui-xs text-muted-foreground">No rule matched — the CoE fallback queue owns it.</p> : (
          <table className="w-full text-ui-xs" aria-label={`Candidate rules for ${d.stage}`}>
            <thead><tr className="text-left text-ui-2xs uppercase tracking-wide text-muted-foreground">
              <th className="py-1 pr-1 font-semibold">#</th><th className="py-1 pr-2 font-semibold">Rule</th><th className="py-1 pr-2 font-semibold">Approver</th>
              <th className="py-1 pr-2 text-right font-semibold">Prio</th><th className="py-1 text-right font-semibold">Spec</th>
            </tr></thead>
            <tbody>
              {candidates.map((c, i) => {
                const win = c.rule_id === d.rule_id;
                return (
                  <tr key={c.rule_id} className={`border-t border-border/50 ${win ? "font-semibold text-foreground" : "text-muted-foreground"}`} data-testid="candidate-row" data-winner={win || undefined}>
                    <td className="py-1 pr-1 font-mono">{i + 1}</td>
                    <td className="py-1 pr-2 font-mono"><span className="inline-flex items-center gap-1">{win && <Crown size={11} className="text-warning" aria-label="winner" />}{c.rule_id}</span></td>
                    <td className="truncate py-1 pr-2">{people.get(c.approver_email)?.display_name ?? localPart(c.approver_email)}</td>
                    <td className="py-1 pr-2 text-right font-mono">{c.priority}</td>
                    <td className="py-1 text-right font-mono">{c.specificity}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </motion.div>
  );
}

export function RouteTester({ franchises, regions, prefill, coverage, rules, disabledReason }: {
  franchises: string[];
  regions: string[];
  /** set by a coverage click; `nonce` makes a repeat click re-run */
  prefill: (TesterInput & { nonce: number }) | null;
  coverage?: CoverageMap;
  rules: RoutingRule[];
  disabledReason?: string | null;
}) {
  const [input, setInput] = useState<TesterInput>(() => ({
    franchise: franchises[0] ?? "", source_region: regions[0] ?? "", dest_region: regions[1] ?? regions[0] ?? "", value_usd: 100_000,
  }));
  const [result, setResult] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const seq = useRef(0);

  const run = async (inp: TesterInput) => {
    const my = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      const r = await apiPost<Preview>("/routing/preview", inp);
      if (my === seq.current) setResult(r);
    } catch (e) {
      if (my === seq.current) setError(e);
    } finally {
      if (my === seq.current) setBusy(false);
    }
  };

  useEffect(() => {
    if (!prefill) return;
    const { nonce: _n, ...inp } = prefill;
    setInput(inp);
    void run(inp);
  }, [prefill]);

  // empty option lists arrive late (reference loads after the page): fill blanks once they exist
  useEffect(() => {
    setInput((x) => {
      const keep = (v: string, list: string[], d: string) => (v && list.includes(v) ? v : d || v);
      const n = { ...x, franchise: keep(x.franchise, franchises, franchises[0] ?? ""), source_region: keep(x.source_region, regions, regions[0] ?? ""),
        dest_region: keep(x.dest_region, regions, regions[1] ?? regions[0] ?? "") };
      return n.franchise === x.franchise && n.source_region === x.source_region && n.dest_region === x.dest_region ? x : n;
    });
  }, [franchises, regions]);

  // "Try" chips straight from the current coverage: one combination per warning kind, plus the top value band
  const tries = useMemo(() => {
    const out: { label: string; input: TesterInput }[] = [];
    for (const code of ["ROUTING_GAP", "AMBIGUOUS_RULES", "OUT_OF_OFFICE", "INACTIVE_APPROVER"] as const) {
      for (const s of STAGES) {
        const c = coverage?.[s]?.find((x) => x.warnings.includes(code));
        if (c) {
          const inp = probeToInput({ stage: s, franchise: c.franchise, region: c.region }, franchises, regions);
          out.push({ label: `${FLAG_META[code].label}: ${inp.franchise} · ${inp.source_region} → ${inp.dest_region}`, input: inp });
          break;
        }
      }
    }
    const band = rules.filter((r) => r.active && r.min_value_usd > 0).sort((a, b) => b.min_value_usd - a.min_value_usd)[0];
    if (band) out.push({ label: `Value band: ≥ ${usd(band.min_value_usd)}`, input: { ...input, value_usd: Math.round(band.min_value_usd * 1.1) } });
    return out;
    // `input` only seeds the value-band chip's other fields
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coverage, rules, franchises, regions]);

  const set = <K extends keyof TesterInput>(k: K, v: TesterInput[K]) => setInput((x) => ({ ...x, [k]: v }));
  const valid = input.franchise && input.source_region && input.dest_region && Number.isFinite(input.value_usd) && input.value_usd >= 0;
  const decisions = result ? STAGES.map((s) => result.decisions.find((d) => d.stage === s)).filter((d): d is RouteDecision => !!d) : [];

  return (
    <div className="space-y-4" data-testid="route-tester">
      <Card title="Who approves this?" icon={<Sparkles size={16} />}
        subtitle="Describe a transfer and see exactly who the engine assigns at Finance, Trade and IBP — and why. A preview only: nothing is created or routed.">
        <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_1fr_auto] lg:items-end" onSubmit={(e) => { e.preventDefault(); if (valid) void run(input); }}>
          <Field label="Franchise">
            {(id) => <select id={id} value={input.franchise} onChange={(e) => set("franchise", e.target.value)} className={INPUT}>
              {franchises.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>}
          </Field>
          <Field label="Ships from (region)">
            {(id) => <select id={id} value={input.source_region} onChange={(e) => set("source_region", e.target.value)} className={INPUT}>
              {regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>}
          </Field>
          <Field label="Ships to (region)">
            {(id) => <select id={id} value={input.dest_region} onChange={(e) => set("dest_region", e.target.value)} className={INPUT}>
              {regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>}
          </Field>
          <Field label="Goods value (USD)">
            {(id) => <input id={id} type="number" min={0} step={10000} value={Number.isFinite(input.value_usd) ? input.value_usd : ""}
              onChange={(e) => set("value_usd", e.target.value === "" ? NaN : Number(e.target.value))} className={`${INPUT} font-mono`} />}
          </Field>
          <Button type="submit" variant="primary" icon={<Play size={14} />} disabled={!valid || busy || !!disabledReason} data-testid="tester-run">
            {busy ? "Routing…" : "Route it"}
          </Button>
        </form>
        {tries.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5" data-testid="tester-tries">
            <span className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Try</span>
            {tries.map((t) => (
              <button key={t.label} type="button" onClick={() => { setInput(t.input); void run(t.input); }}
                className="rounded-full border border-border px-2.5 py-0.5 text-ui-2xs font-semibold text-muted-foreground transition hover:border-primary/50 hover:text-foreground">
                {t.label}
              </button>
            ))}
          </div>
        )}
        {disabledReason && <p className="mt-2 text-ui-xs text-muted-foreground">{disabledReason}</p>}
        <div className="mt-3"><FormError error={error} testId="tester-error" /></div>
      </Card>
      {result ? (
        <>
          {result.source === "synthetic" && (
            <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-ui-xs text-warning" data-testid="tester-synthetic">
              Previewed against the labelled synthetic copy of the rules and people (the live store is unavailable).
            </p>
          )}
          <div className="grid gap-3 lg:grid-cols-3" data-testid="decisions">
            {decisions.map((d, i) => <DecisionCard key={d.stage} d={d} delay={i} />)}
          </div>
        </>
      ) : !busy && !error ? (
        <EmptyState compact title="Pick a transfer and route it" message="Or click any cell on the Coverage tab to open it here." />
      ) : null}
    </div>
  );
}
