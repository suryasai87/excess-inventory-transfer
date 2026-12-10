// Request tabs other than the conversation: Details (financials + inventory facts), Routing (why each approver,
// reroutes, live re-run of the engine), Activity (timeline) and SAP (simulated stock transport order).
import {
  Ban, BellRing, CalendarRange, Check, CircleDot, CircleX, MessageCircleQuestion, MessageSquare, PackageCheck, Pencil, Play, Reply,
  Route, Send, Ship, Shuffle, Truck,
} from "lucide-react";
import { ReactNode, useState } from "react";
import { Lane, Money, PersonChip, SimulatedSapTag, StageBadge } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import { ago, date, dateTime, num } from "../../lib/format";
import type { RequestDetail } from "../../lib/types";
import { AssignedViaBadge, RoutingWarnings } from "./Badges";
import { ASSIGNED_VIA, rerouteReasonLabel } from "./labels";
import { RoutingDecisionList, useRoutingPreview } from "./RoutingPreview";

function Stat({ label, children, tone, hint }: { label: string; children: ReactNode; tone?: "success" | "warning" | "danger"; hint?: string }) {
  const cls = tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : tone === "danger" ? "text-destructive" : "";
  return (
    <div className="rounded-lg border border-border/70 bg-background/40 px-3 py-2" title={hint}>
      <div className="text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={`mt-0.5 text-ui-md font-semibold ${cls}`}>{children}</div>
    </div>
  );
}

function Section({ title, children, icon }: { title: string; children: ReactNode; icon?: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-ui-xs font-bold uppercase tracking-wide text-muted-foreground">{icon}{title}</h3>
      {children}
    </section>
  );
}

export function DetailsPanel({ detail: d }: { detail: RequestDetail }) {
  const o = d.opportunity;
  const expiry = d.months_to_expiry ?? o?.months_to_expiry ?? null;
  return (
    <div className="space-y-5" data-testid="details-panel">
      <Section title="Financials">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Stat label="Transfer value"><Money value={d.value_usd} /></Stat>
          <Stat label="Quantity × unit cost" hint="Units moved × standard unit cost"><span className="num">{num(d.quantity)}</span> <span className="text-ui-xs text-muted-foreground">× <Money value={d.unit_cost_usd} /></span></Stat>
          <Stat label="Freight (est.)"><Money value={d.freight_est_usd} /></Stat>
          <Stat label="Duty (est.)"><Money value={d.duty_est_usd} /></Stat>
          <Stat label="Write-off avoided" tone="success"><Money value={d.write_off_avoided_usd} /></Stat>
          <Stat label="Net benefit" tone={typeof d.net_benefit_usd === "number" && d.net_benefit_usd < 0 ? "danger" : "success"} hint="Write-off avoided − freight − duty"><Money value={d.net_benefit_usd} /></Stat>
        </div>
      </Section>
      <Section title="Inventory facts">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Stat label="Months to expiry" tone={expiry !== null && expiry < 6 ? "warning" : undefined}>{expiry === null ? "—" : <span className="num">{num(expiry, 1)}</span>}</Stat>
          <Stat label="Registered in destination" tone={d.registered_in_dest ? "success" : "danger"}>{d.registered_in_dest ? "Yes" : "No — needs registration"}</Stat>
          <Stat label="Export class" tone={d.export_control && d.export_control !== "EAR99" ? "warning" : undefined}><span className="font-mono">{d.export_control || "—"}</span></Stat>
          <Stat label="SKU"><span className="font-mono text-ui-sm">{d.sku || "—"}</span></Stat>
          <Stat label="Product family">{d.product_family || "—"}</Stat>
          <Stat label="Need by">{d.need_by_date ? date(d.need_by_date) : "—"}</Stat>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-ui-xs text-muted-foreground">
          <Lane from={d.source_location} to={d.dest_location} fromRegion={d.source_region} toRegion={d.dest_region} />
          {d.product_name && <span>· {d.product_name}</span>}
          {d.franchise && <span>· {d.franchise}</span>}
          {o?.lead_time_days ? <span>· {o.lead_time_days} d lead time</span> : null}
        </div>
      </Section>
      <Section title="Justification">
        {d.justification ? <p className="whitespace-pre-wrap text-ui-sm leading-relaxed">{d.justification}</p> : <p className="text-ui-sm text-muted-foreground">No justification written.</p>}
      </Section>
      {o && (
        <Section title={`Opportunity ${o.opportunity_id ?? ""}`}>
          {o.rationale && <p className="text-ui-sm leading-relaxed text-muted-foreground">{o.rationale}</p>}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Score"><span className="num">{num(o.score, 0)}</span></Stat>
            <Stat label="Source days of supply"><span className="num">{num(o.source_days_of_supply, 0)}</span></Stat>
            <Stat label="Dest. days of supply" tone={typeof o.dest_days_of_supply === "number" && o.dest_days_of_supply < 21 ? "warning" : undefined}><span className="num">{num(o.dest_days_of_supply, 0)}</span></Stat>
            <Stat label="Transferable units"><span className="num">{num(o.transferable_units)}</span></Stat>
          </div>
        </Section>
      )}
    </div>
  );
}

export function RoutingPanel({ detail: d }: { detail: RequestDetail }) {
  const [nonce, setNonce] = useState(0);
  const input = nonce > 0 && d.franchise && d.source_region && d.dest_region
    ? { franchise: d.franchise, source_region: d.source_region, dest_region: d.dest_region, value_usd: d.value_usd } : null;
  const preview = useRoutingPreview(input, 0, nonce);
  return (
    <div className="space-y-5" data-testid="routing-panel">
      <Section title="Why each approver" icon={<Route size={12} />}>
        {d.steps.length === 0 && <p className="text-ui-sm text-muted-foreground">Not routed yet — the engine assigns all three stages on submit. Run the preview below to see who it would pick.</p>}
        <ul className="space-y-2">
          {d.steps.map((s) => {
            const via = (ASSIGNED_VIA as Record<string, (typeof ASSIGNED_VIA)["rule"]>)[s.assigned_via];
            return (
              <li key={s.stage} className="rounded-lg border border-border/80 bg-background/40 p-2.5" data-testid="routing-step">
                <div className="flex flex-wrap items-center gap-2">
                  <StageBadge stage={s.stage} short={false} />
                  <PersonChip person={s.assignee} size={22} showTitle />
                  <AssignedViaBadge via={s.assigned_via} ruleId={s.rule_id} />
                </div>
                <p className="mt-1.5 text-ui-xs leading-relaxed text-muted-foreground">
                  {s.rule_id ? <>Rule <span className="font-mono text-foreground">{s.rule_id}{s.rule_version ? ` v${s.rule_version}` : ""}</span> matched. </> : <>No rule matched. </>}
                  {via?.explain}
                  {s.original_assignee_email && s.original_assignee_email !== s.assignee.email && <> Rule owner: <span className="font-mono">{s.original_assignee_email}</span>.</>}
                </p>
                {s.routing_warnings.length > 0 && <div className="mt-1.5"><RoutingWarnings warnings={s.routing_warnings} /></div>}
              </li>
            );
          })}
        </ul>
      </Section>
      <Section title={`Reroutes (${d.reroutes.length})`} icon={<Shuffle size={12} />}>
        {d.reroutes.length === 0 ? <p className="text-ui-sm text-muted-foreground">No reroutes — every step is still with the approver the engine chose.</p> : (
          <ul className="space-y-2" data-testid="reroutes">
            {d.reroutes.map((r) => (
              <li key={r.reroute_id} className="rounded-lg border border-border/80 bg-background/40 p-2.5 text-ui-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <StageBadge stage={r.stage} />
                  <PersonChip person={r.from} size={20} />
                  <span className="text-muted-foreground">→</span>
                  <PersonChip person={r.to} size={20} />
                  <StatusChip status={r.auto ? "AUTO" : "MANUAL"} tone={r.auto ? "info" : "warning"} label={r.auto ? "auto-corrected by engine" : "manual reroute"} />
                </div>
                <p className="mt-1 text-muted-foreground">
                  <span className="font-semibold text-foreground">{rerouteReasonLabel(r.reason_code)}</span>
                  {r.reason_text ? ` — ${r.reason_text}` : ""}
                  {r.rule_id ? <> · <span className="font-mono">{r.rule_id}</span></> : null}
                  {" · "}{r.actor ? `${r.actor.split("@")[0]} · ` : ""}<span title={dateTime(r.created_at)}>{ago(r.created_at)}</span>
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Routing engine, today" icon={<Play size={12} />}>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" icon={<Play size={12} />} onClick={() => setNonce((n) => n + 1)} disabled={preview.loading || !d.franchise} data-testid="rerun-preview">
            {nonce ? "Re-run again" : "Re-run routing preview"}
          </Button>
          <span className="text-ui-2xs text-muted-foreground">Resolves the current rules and directory for this lane and value — shows whether today's routing still matches the assignees.</span>
        </div>
        {preview.loading && <p className="text-ui-xs text-muted-foreground" role="status">Resolving…</p>}
        {preview.error && <p className="text-ui-xs text-warning" role="alert">Preview unavailable: {preview.error}</p>}
        {preview.decisions.length > 0 && <RoutingDecisionList decisions={preview.decisions} compareTo={d.steps} />}
      </Section>
    </div>
  );
}

const EVENT_ICON: Record<string, ReactNode> = {
  submit: <Send size={12} />, approve: <Check size={12} />, reject: <Ban size={12} />, request_info: <MessageCircleQuestion size={12} />,
  provide_info: <Reply size={12} />, reroute: <Shuffle size={12} />, nudge: <BellRing size={12} />, send_to_sap: <Truck size={12} />,
  goods_issue: <Ship size={12} />, goods_receipt: <PackageCheck size={12} />, cancel: <CircleX size={12} />, assign_wave: <CalendarRange size={12} />,
  comment: <MessageSquare size={12} />, create: <Pencil size={12} />, created: <Pencil size={12} />, update: <Pencil size={12} />,
};
const EVENT_TONE: Record<string, string> = {
  approve: "text-success bg-success/12", reject: "text-destructive bg-destructive/12", cancel: "text-destructive bg-destructive/12",
  request_info: "text-warning bg-warning/12", reroute: "text-info bg-info/12", send_to_sap: "text-stage-sap bg-stage-sap/12",
  goods_issue: "text-stage-sap bg-stage-sap/12", goods_receipt: "text-success bg-success/12",
};

export function ActivityPanel({ detail: d }: { detail: RequestDetail }) {
  const events = [...d.activity].sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
  if (!events.length) return <EmptyState compact title="No activity yet" message="Every action, comment and reroute on this request is recorded here." />;
  return (
    <ol className="relative space-y-3 border-l border-border pl-5" data-testid="activity-panel">
      {events.map((e) => {
        const kind = (e.kind ?? "").toLowerCase();
        return (
          <li key={e.event_id} className="relative" data-testid="activity-event">
            <span className={`absolute -left-[31px] top-0 grid h-5 w-5 place-items-center rounded-full ring-4 ring-background ${EVENT_TONE[kind] ?? "bg-muted text-muted-foreground"}`}>
              {EVENT_ICON[kind] ?? <CircleDot size={12} />}
            </span>
            <div className="text-ui-sm leading-snug">{e.summary || kind.replace(/_/g, " ")}</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-ui-2xs text-muted-foreground">
              <PersonChip person={e.actor} size={16} />
              {e.real_user && e.real_user !== e.actor.email && <span title="Signed-in user acting as this persona">via {e.real_user.split("@")[0]}</span>}
              <span title={dateTime(e.occurred_at)}>{ago(e.occurred_at)}</span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const SAP_STEPS = [
  { key: "CREATED", label: "STO created", at: (o: NonNullable<RequestDetail["sap_order"]>) => o.created_at },
  { key: "GOODS_ISSUED", label: "Goods issued", at: (o: NonNullable<RequestDetail["sap_order"]>) => o.goods_issued_at },
  { key: "GOODS_RECEIVED", label: "Goods received", at: (o: NonNullable<RequestDetail["sap_order"]>) => o.goods_received_at },
] as const;

export function SapPanel({ detail: d }: { detail: RequestDetail }) {
  const o = d.sap_order;
  if (!o) {
    return (
      <EmptyState compact icon={<Truck size={18} />} title="No stock transport order yet"
        message={d.status === "READY_FOR_SAP" ? "All three approvals are in — send it to SAP to create the STO (simulated)." : "The STO is created when the request is sent to SAP after the IBP approval."}
        action={<SimulatedSapTag />} />
    );
  }
  const reached = SAP_STEPS.findIndex((s) => s.key === o.status);
  return (
    <div className="space-y-3" data-testid="sap-panel">
      <div className="rounded-xl border border-stage-sap/35 bg-stage-sap/5 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">Stock transport order</div>
            <div className="font-mono text-ui-2xl font-medium tracking-tight" data-testid="sto-number">{o.sto_number}</div>
            <div className="text-ui-xs text-muted-foreground">Doc type <span className="font-mono">{o.doc_type || "UB"}</span> · created by {o.created_by ? o.created_by.split("@")[0] : "—"} · {dateTime(o.created_at)}</div>
          </div>
          <span className="flex flex-col items-end gap-1"><SimulatedSapTag /><StatusChip status={o.status} /></span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-ui-xs sm:grid-cols-4">
          <div><div className="text-muted-foreground">Supplying plant</div><div className="font-mono font-semibold">{o.supplying_plant}</div></div>
          <div><div className="text-muted-foreground">Receiving plant</div><div className="font-mono font-semibold">{o.receiving_plant}</div></div>
          <div><div className="text-muted-foreground">Material</div><div className="font-mono font-semibold">{o.sku}</div></div>
          <div><div className="text-muted-foreground">Quantity</div><div className="font-mono font-semibold">{num(o.quantity)}</div></div>
        </div>
      </div>
      <ol className="grid grid-cols-3 gap-2" aria-label="SAP status">
        {SAP_STEPS.map((s, i) => {
          const done = i <= reached;
          const at = s.at(o);
          return (
            <li key={s.key} data-testid="sap-step" data-done={done ? "true" : "false"}
              className={`rounded-lg border px-3 py-2 ${done ? "border-stage-sap/45 bg-stage-sap/10" : "border-dashed border-border"}`}>
              <div className={`flex items-center gap-1.5 text-ui-xs font-semibold ${done ? "text-stage-sap" : "text-muted-foreground"}`}>
                {done ? <Check size={12} /> : <CircleDot size={12} />}{s.label}
              </div>
              <div className="text-ui-2xs text-muted-foreground">{at ? dateTime(at) : "pending"}</div>
            </li>
          );
        })}
      </ol>
      {!o.simulated && <p className="text-ui-2xs text-warning">The order is flagged as not simulated — check the SAP connector configuration.</p>}
    </div>
  );
}
