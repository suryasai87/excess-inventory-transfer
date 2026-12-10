// Live routing preview (POST /api/routing/preview): who Finance, Trade and IBP will be BEFORE anything is submitted —
// the headline fix for misrouted approvals. Each decision says how it was chosen and why.
import { CircleCheck, Route, Shuffle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PersonChip, StageBadge } from "../../components/domain";
import { Skeleton } from "../../components/Skeleton";
import { useAppState } from "../../context/AppState";
import { ApiError, apiPost } from "../../lib/api";
import type { ApprovalStep, Person, PersonRef, RouteDecision } from "../../lib/types";
import { AssignedViaBadge, RoutingWarnings } from "./Badges";
import { isStage } from "./normalize";

export interface PreviewInput { franchise: string; source_region: string; dest_region: string; value_usd: number }

interface PreviewState { decisions: RouteDecision[]; source: string | null; loading: boolean; error: string | null; ran: boolean }
const IDLE: PreviewState = { decisions: [], source: null, loading: false, error: null, ran: false };

function cleanDecisions(v: unknown): RouteDecision[] {
  if (!Array.isArray(v)) return [];
  return v.filter((d): d is RouteDecision => !!d && typeof d === "object" && isStage((d as RouteDecision).stage))
    .map((d) => ({ ...d, warnings: Array.isArray(d.warnings) ? d.warnings.filter((w) => w && typeof w === "object") : [] }))
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

/** Debounced preview; `input = null` stays idle. `nonce` forces a re-run with the same input. */
export function useRoutingPreview(input: PreviewInput | null, debounceMs = 300, nonce = 0): PreviewState {
  const [state, setState] = useState<PreviewState>(IDLE);
  const key = input && input.franchise && input.source_region && input.dest_region ? JSON.stringify(input) : null;
  useEffect(() => {
    if (!key) { setState(IDLE); return; }
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    const t = setTimeout(() => {
      apiPost<{ decisions?: unknown; source?: string }>("/routing/preview", JSON.parse(key))
        .then((r) => { if (alive) setState({ decisions: cleanDecisions(r?.decisions), source: r?.source ?? null, loading: false, error: null, ran: true }); })
        .catch((e: unknown) => { if (alive) setState((s) => ({ ...s, loading: false, ran: true, error: e instanceof ApiError ? e.detail || e.message : "Preview unavailable" })); });
    }, debounceMs);
    return () => { alive = false; clearTimeout(t); };
  }, [key, debounceMs, nonce]);
  return state;
}

function refFor(email: string, name: string, people: Person[]): PersonRef {
  const p = people.find((x) => x.email === email);
  return p ? { email, display_name: p.display_name, title: p.title, avatar_hue: p.avatar_hue } : { email, display_name: name || email.split("@")[0]! };
}

export function RoutingDecisionList({ decisions, compareTo }: { decisions: RouteDecision[]; compareTo?: ApprovalStep[] }) {
  const { people } = useAppState();
  return (
    <ol className="space-y-2" data-testid="routing-decisions">
      {decisions.map((d) => {
        const cur = compareTo?.find((s) => s.stage === d.stage);
        const same = cur ? cur.assignee.email === d.assignee_email : null;
        return (
          <li key={d.stage} className="rounded-lg border border-border/80 bg-background/40 p-2.5" data-testid="routing-decision" data-stage={d.stage}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2">
                <StageBadge stage={d.stage} />
                <PersonChip person={refFor(d.assignee_email, d.assignee_name, people)} size={22} showTitle />
              </span>
              <span className="flex items-center gap-1.5">
                <AssignedViaBadge via={d.assigned_via} ruleId={d.rule_id} />
                {d.rule_id && <span className="font-mono text-ui-2xs text-muted-foreground">{d.rule_id}{d.rule_version ? ` v${d.rule_version}` : ""}</span>}
                {typeof d.sla_hours === "number" && <span className="font-mono text-ui-2xs text-muted-foreground">{d.sla_hours} h SLA</span>}
              </span>
            </div>
            {d.warnings.length > 0 && <div className="mt-1.5"><RoutingWarnings warnings={d.warnings.map((w) => `${w.code}: ${w.message}`)} /></div>}
            {d.explanation && <p className="mt-1.5 text-ui-xs leading-relaxed text-muted-foreground">{d.explanation}</p>}
            {same !== null && cur && (
              <p className={`mt-1.5 flex items-center gap-1.5 text-ui-2xs font-semibold ${same ? "text-success" : "text-info"}`} data-testid="routing-compare">
                {same ? <CircleCheck size={12} /> : <Shuffle size={12} />}
                {same ? "Same as the current assignee" : `Current assignee: ${cur.assignee.display_name} (${cur.assigned_via.replace(/_/g, " ")})`}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Panel used by the new-request form: header, loading shimmer, decisions, errors. */
export function RoutingPreviewPanel({ input, emptyHint, debounceMs = 300 }: { input: PreviewInput | null; emptyHint?: string; debounceMs?: number }) {
  const p = useRoutingPreview(input, debounceMs);
  const warnings = useMemo(() => p.decisions.reduce((n, d) => n + d.warnings.length, 0), [p.decisions]);
  return (
    <section className="rounded-xl border border-border bg-card/50 p-3" aria-label="Routing preview" data-testid="routing-preview">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-ui-sm font-bold"><Route size={14} className="text-primary" /> Routing preview</h3>
        <span className="text-ui-2xs text-muted-foreground" aria-live="polite">
          {p.loading ? "Resolving…" : p.ran && !p.error ? (warnings ? `${warnings} routing note${warnings === 1 ? "" : "s"}` : "No routing issues") : null}
          {p.source === "synthetic" && <span className="ml-1 text-warning">· synthetic</span>}
        </span>
      </header>
      <p className="mb-2 text-ui-2xs leading-relaxed text-muted-foreground">The deterministic routing engine picks each approver from the business-authored rules — before you submit, so nothing lands with the wrong person.</p>
      {!input && <p className="text-ui-xs text-muted-foreground">{emptyHint ?? "Fill in the lane to see who will approve."}</p>}
      {input && p.loading && !p.decisions.length && <div className="space-y-2" role="status" aria-label="Loading routing preview"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div>}
      {input && p.error && <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-ui-xs text-warning" role="alert">Preview unavailable: {p.error}</p>}
      {input && p.decisions.length > 0 && <div className={p.loading ? "opacity-60 transition-opacity" : ""}><RoutingDecisionList decisions={p.decisions} /></div>}
      {input && p.ran && !p.loading && !p.error && !p.decisions.length && <p className="text-ui-xs text-muted-foreground">The engine returned no decisions for this lane.</p>}
    </section>
  );
}
