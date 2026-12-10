// New transfer request — from a gold opportunity (prefilled, quantity ≤ transferable units, value pro-rated live) or
// manual (SKU + source / destination sites). A live routing preview shows the three approvers BEFORE submitting.
import { ExternalLink, PackagePlus, Send, TriangleAlert } from "lucide-react";
import { ReactNode, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Lane, Money } from "../../components/domain";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { useApi } from "../../hooks/useApi";
import { apiSend, newIdempotencyKey, withQuery } from "../../lib/api";
import { num } from "../../lib/format";
import type { ExcessPosition, Opportunity, Priority, RequestDetail } from "../../lib/types";
import { describeWriteError, requestIdIn, WriteError } from "./errors";
import { useWaves } from "./hooks";
import { actingName } from "./labels";
import { Modal } from "./Layer";
import { normalizeDetail } from "./normalize";
import { PreviewInput, RoutingPreviewPanel } from "./RoutingPreview";

export interface NewRequestModalProps {
  open: boolean;
  onClose: () => void;
  /** prefill from a gold opportunity (Excess Inventory page); omitted = manual request */
  opportunity?: Opportunity | null;
  onCreated?: (detail: RequestDetail) => void;
}

const PRIORITIES: Priority[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];
const FIELD = "w-full rounded-lg border border-input bg-background/60 px-3 py-2 text-ui-sm outline-none focus:border-ring disabled:opacity-60";
const LIVE_STATUSES = ["DRAFT", "IN_REVIEW", "READY_FOR_SAP", "SAP_POSTED", "IN_TRANSIT", "RECEIVED"];

export function NewRequestModal(props: NewRequestModalProps) {
  // one session per opening: a fresh idempotency key, and the opportunity pinned so the closing animation
  // does not flip the form to manual when the parent clears its selection
  const [session, setSession] = useState<{ key: string; opp: Opportunity | null } | null>(null);
  const [prevOpen, setPrevOpen] = useState(false);
  if (props.open !== prevOpen) {
    setPrevOpen(props.open);
    if (props.open) setSession({ key: newIdempotencyKey(), opp: props.opportunity ?? null });
  }
  const opp = (props.open ? props.opportunity ?? null : session?.opp) ?? null;
  return (
    <Modal open={props.open} onClose={props.onClose} size="xl" testId="new-request-modal" icon={<PackagePlus size={18} className="text-primary" />}
      title={opp ? "New transfer request" : "New manual transfer request"}
      subtitle={opp ? <span>From opportunity <span className="font-mono">{opp.opportunity_id}</span> · {opp.product_name}</span> : "Move stock that is not on the opportunity list — costs come from the gold excess / material data."}>
      {session && <NewRequestForm key={session.key} idemKey={session.key} {...props} opportunity={session.opp} />}
    </Modal>
  );
}

function defaultPriority(months: number | null | undefined): Priority {
  if (typeof months !== "number") return "MEDIUM";
  if (months <= 3) return "CRITICAL";
  if (months <= 6) return "HIGH";
  return "MEDIUM";
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function Field({ label, required, hint, children, htmlFor }: { label: string; required?: boolean; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div>
      <label className="mb-1 block text-ui-xs font-semibold" htmlFor={htmlFor}>{label}{required && <span className="text-destructive"> *</span>}</label>
      {children}
      {hint && <p className="mt-1 text-ui-2xs leading-relaxed text-muted-foreground">{hint}</p>}
    </div>
  );
}

function NewRequestForm({ idemKey, onClose, opportunity: opp, onCreated }: NewRequestModalProps & { idemKey: string; opportunity: Opportunity | null }) {
  const { reference, me } = useAppState();
  const waves = useWaves();
  const max = opp ? Math.max(0, Math.floor(opp.transferable_units || 0)) : null;

  const [qty, setQty] = useState(opp ? String(max ?? "") : "");
  const [title, setTitle] = useState(opp ? `${opp.product_name} · ${opp.source_location} → ${opp.dest_location}` : "");
  const [priority, setPriority] = useState<Priority>(defaultPriority(opp?.months_to_expiry));
  const [needBy, setNeedBy] = useState("");
  const [justification, setJustification] = useState(opp?.rationale ?? "");
  const [waveId, setWaveId] = useState("");
  // manual
  const [sku, setSku] = useState("");
  const [src, setSrc] = useState("");
  const [dst, setDst] = useState("");
  const [franchise, setFranchise] = useState("");
  const [franchiseTouched, setFranchiseTouched] = useState(false);

  const [busy, setBusy] = useState<"draft" | "submit" | null>(null);
  const [err, setErr] = useState<WriteError | null>(null);
  const [dupId, setDupId] = useState<string | null>(null);

  const q = Number.parseInt(qty, 10);
  const qOk = Number.isFinite(q) && q >= 1 && String(q) === qty.trim() && (max === null || q <= max);
  const locations = reference?.locations ?? [];
  const srcLoc = locations.find((l) => l.location_id === src);
  const dstLoc = locations.find((l) => l.location_id === dst);

  // manual: look the SKU up in the gold excess positions (franchise + unit cost for the preview)
  const debSku = useDebounced(sku.trim(), 400);
  const lookup = useApi<{ rows?: ExcessPosition[] }>(!opp && debSku.length >= 3 ? withQuery("/excess", { q: debSku, limit: 25 }) : null);
  const match = useMemo(() => {
    const rows = Array.isArray(lookup.data?.rows) ? lookup.data!.rows! : [];
    const same = rows.filter((r) => r && r.sku?.toLowerCase() === debSku.toLowerCase());
    return same.find((r) => r.location_id === src) ?? same[0] ?? null;
  }, [lookup.data, debSku, src]);
  useEffect(() => {
    if (match && !franchiseTouched) setFranchise(match.franchise);
  }, [match, franchiseTouched]);
  const unitCost = opp ? opp.unit_cost_usd : match && match.excess_units > 0 ? match.excess_value_usd / match.excess_units : null;

  // pro-rated economics (opportunity) or estimate (manual)
  const ratio = opp && max ? (qOk ? q : 0) / max : 0;
  const econ = opp ? {
    value: opp.value_usd * ratio, freight: opp.freight_est_usd * ratio, duty: opp.duty_est_usd * ratio,
    writeOff: opp.write_off_avoided_usd * ratio, net: opp.net_benefit_usd * ratio,
  } : null;
  const estValue = opp ? econ!.value : unitCost !== null && qOk ? unitCost * q : null;

  const previewInput: PreviewInput | null = opp
    ? (qOk ? { franchise: opp.franchise, source_region: opp.source_region, dest_region: opp.dest_region, value_usd: Math.round((econ!.value) * 100) / 100 } : null)
    : franchise && srcLoc && dstLoc ? { franchise, source_region: srcLoc.region, dest_region: dstLoc.region, value_usd: estValue !== null ? Math.round(estValue * 100) / 100 : 0 } : null;

  const existing = opp?.request_id && (!opp.request_status || LIVE_STATUSES.includes(opp.request_status)) ? opp.request_id : null;

  const missing: string | null =
    !opp && !sku.trim() ? "Enter the SKU."
      : !opp && !src ? "Pick the source site."
        : !opp && !dst ? "Pick the destination site."
          : !opp && src === dst ? "Source and destination must differ."
            : !qOk ? (max !== null ? `Quantity must be a whole number from 1 to ${num(max)}.` : "Quantity must be a whole number ≥ 1.")
              : !justification.trim() ? "Write a short justification for the approvers."
                : null;

  const create = async (submit: boolean) => {
    if (missing || busy) return;
    setBusy(submit ? "submit" : "draft");
    setErr(null);
    setDupId(null);
    const body: Record<string, unknown> = opp
      ? { opportunity_id: opp.opportunity_id, quantity: q }
      : { sku: sku.trim(), source_location: src, dest_location: dst, quantity: q };
    if (title.trim()) body.title = title.trim();
    body.justification = justification.trim();
    body.priority = priority;
    if (needBy) body.need_by_date = needBy;
    if (waveId) body.wave_id = waveId;
    body.submit = submit;
    try {
      const res = await apiSend<RequestDetail>("POST", "/requests", body, { headers: { "Idempotency-Key": `${idemKey}:${submit ? "submit" : "draft"}` } });
      onCreated?.(normalizeDetail(res));
      onClose();
    } catch (e) {
      const w = describeWriteError(e, actingName(me));
      if (w.kind === "duplicate") setDupId(requestIdIn(w.message) ?? opp?.request_id ?? null);
      setErr(w);
    } finally {
      setBusy(null);
    }
  };

  const priorities = reference?.priorities?.length ? reference.priorities : PRIORITIES;
  const openWaves = waves.list.filter((w) => w.status !== "CLOSED");

  return (
    <form onSubmit={(e) => { e.preventDefault(); void create(true); }} className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]" data-testid="new-request-form">
      <div className="space-y-3">
        {opp ? (
          <div className="rounded-lg border border-border/80 bg-background/40 p-3 text-ui-xs" data-testid="opportunity-summary">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">{opp.product_name} <span className="font-mono font-normal text-muted-foreground">{opp.sku}</span></span>
              <span className="text-muted-foreground">{opp.franchise} · {opp.product_family}</span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-3 text-muted-foreground">
              <Lane from={opp.source_location} to={opp.dest_location} fromRegion={opp.source_region} toRegion={opp.dest_region} />
              <span>{num(opp.months_to_expiry, 1)} months to expiry</span>
              {!opp.registered_in_dest && <span className="font-semibold text-destructive">not registered in destination</span>}
              {opp.export_control && opp.export_control !== "EAR99" && <span className="font-mono text-warning">{opp.export_control}</span>}
            </div>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="SKU" required htmlFor="nr-sku" hint={debSku.length >= 3 ? (lookup.loading ? "Looking up the SKU…" : match ? <span>Found <span className="font-semibold text-foreground">{match.product_name}</span> · {match.franchise}{unitCost ? <> · est. <Money value={unitCost} /> / unit</> : null}</span> : "Not in the excess positions — the server costs it from material data.") : "e.g. ORT-KN-1042"}>
              <input id="nr-sku" name="sku" value={sku} onChange={(e) => setSku(e.target.value)} className={`${FIELD} font-mono`} data-autofocus="" autoComplete="off" data-testid="nr-sku" maxLength={40} />
            </Field>
            <Field label="Franchise" hint="Drives the routing preview; filled from the SKU when found." htmlFor="nr-franchise">
              <select id="nr-franchise" name="franchise" value={franchise} onChange={(e) => { setFranchise(e.target.value); setFranchiseTouched(true); }} className={FIELD} data-testid="nr-franchise">
                <option value="">Select…</option>
                {(reference?.franchises ?? []).map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </Field>
            <Field label="Source site" required htmlFor="nr-src">
              <select id="nr-src" name="source_location" value={src} onChange={(e) => setSrc(e.target.value)} className={FIELD} data-testid="nr-source">
                <option value="">Select the shipping site…</option>
                {locations.map((l) => <option key={l.location_id} value={l.location_id}>{l.location_id} — {l.location_name} ({l.region})</option>)}
              </select>
            </Field>
            <Field label="Destination site" required htmlFor="nr-dst">
              <select id="nr-dst" name="dest_location" value={dst} onChange={(e) => setDst(e.target.value)} className={FIELD} data-testid="nr-dest">
                <option value="">Select the receiving site…</option>
                {locations.filter((l) => l.location_id !== src).map((l) => <option key={l.location_id} value={l.location_id}>{l.location_id} — {l.location_name} ({l.region})</option>)}
              </select>
            </Field>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Quantity" required htmlFor="nr-qty" hint={max !== null ? <>Up to <span className="num">{num(max)}</span> transferable units</> : match ? <>{num(match.excess_units)} excess units at {match.location_id}</> : undefined}>
            <input id="nr-qty" name="quantity" type="number" inputMode="numeric" min={1} max={max ?? undefined} step={1} value={qty} onChange={(e) => setQty(e.target.value)}
              className={`${FIELD} num ${qty && !qOk ? "border-destructive" : ""}`} aria-invalid={!!qty && !qOk} data-testid="nr-quantity" data-autofocus={opp ? "" : undefined} />
          </Field>
          <Field label="Priority" htmlFor="nr-priority" hint={opp ? "Suggested from months to expiry" : undefined}>
            <select id="nr-priority" name="priority" value={priority} onChange={(e) => setPriority(e.target.value as Priority)} className={FIELD} data-testid="nr-priority">
              {priorities.map((p) => <option key={p} value={p}>{p.charAt(0) + p.slice(1).toLowerCase()}</option>)}
            </select>
          </Field>
          <Field label="Need by" htmlFor="nr-needby">
            <input id="nr-needby" name="need_by_date" type="date" value={needBy} onChange={(e) => setNeedBy(e.target.value)} className={FIELD} data-testid="nr-needby" />
          </Field>
        </div>

        <Field label="Title" htmlFor="nr-title" hint="Shown on the board card.">
          <input id="nr-title" name="title" value={title} onChange={(e) => setTitle(e.target.value)} className={FIELD} maxLength={160} data-testid="nr-title"
            placeholder={!opp && sku ? `${sku}${src && dst ? ` · ${src} → ${dst}` : ""}` : undefined} />
        </Field>
        <Field label="Justification" required htmlFor="nr-just" hint="Approvers see this first — say why the move is worth it and what happens if it waits.">
          <textarea id="nr-just" name="justification" value={justification} onChange={(e) => setJustification(e.target.value)} rows={4} className={FIELD} maxLength={4000} data-testid="nr-justification" />
        </Field>
        <Field label="Transfer wave" htmlFor="nr-wave" hint="Plan it into a two-week wave now, or leave it in the backlog.">
          <select id="nr-wave" name="wave_id" value={waveId} onChange={(e) => setWaveId(e.target.value)} className={FIELD} data-testid="nr-wave">
            <option value="">Backlog (no wave)</option>
            {openWaves.map((w) => <option key={w.wave_id} value={w.wave_id}>{w.name}{w.status === "ACTIVE" ? " — active" : " — planned"}</option>)}
          </select>
        </Field>
      </div>

      <div className="space-y-3">
        {existing && (
          <div className="rounded-lg border border-warning/45 bg-warning/10 p-2.5 text-ui-xs" data-testid="existing-request">
            <span className="flex items-center gap-1.5 font-semibold text-warning"><TriangleAlert size={13} /> This opportunity already has a live request</span>
            <Link to={`/requests/${encodeURIComponent(existing)}`} onClick={onClose} className="mt-1 inline-flex items-center gap-1 font-mono font-semibold text-primary hover:underline">{existing} <ExternalLink size={11} /></Link>
          </div>
        )}
        <section className="rounded-xl border border-border bg-card/50 p-3" aria-label="Economics" data-testid="economics">
          <h3 className="mb-2 text-ui-sm font-bold">{opp ? "Economics (pro-rated)" : "Estimate"}</h3>
          {econ ? (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-ui-xs">
              <dt className="text-muted-foreground">Transfer value</dt><dd className="text-right font-semibold" data-testid="econ-value"><Money value={econ.value} /></dd>
              <dt className="text-muted-foreground">Freight + duty</dt><dd className="text-right"><Money value={econ.freight + econ.duty} /></dd>
              <dt className="text-muted-foreground">Write-off avoided</dt><dd className="text-right text-success"><Money value={econ.writeOff} /></dd>
              <dt className="text-muted-foreground">Net benefit</dt><dd className="text-right font-semibold text-success" data-testid="econ-net"><Money value={econ.net} /></dd>
            </dl>
          ) : (
            <p className="text-ui-xs leading-relaxed text-muted-foreground" data-testid="econ-manual">
              {estValue !== null ? <>About <span className="font-semibold text-foreground"><Money value={estValue} /></span> at the gold unit cost. Freight, duty and write-off avoided are computed by the server.</> : "The server costs the move from gold excess / material data when you save. Value-threshold rules (e.g. ≥ $400k → VP Finance) apply once the value is known."}
            </p>
          )}
        </section>
        <RoutingPreviewPanel input={previewInput} emptyHint={opp ? "Enter a valid quantity to preview the approvers." : "Pick the franchise and both sites to preview the approvers."} />
      </div>

      <div className="md:col-span-2">
        {err && (
          <div role="alert" data-testid="create-error" className={`mb-2 rounded-lg border p-2.5 text-ui-xs leading-relaxed ${err.kind === "store" || err.kind === "duplicate" ? "border-warning/45 bg-warning/10" : "border-destructive/45 bg-destructive/10"}`}>
            <div className="font-semibold">{err.kind === "duplicate" ? "This opportunity already has a live request" : err.title}</div>
            <div className="mt-0.5 text-muted-foreground">{err.message}</div>
            {dupId && (
              <Link to={`/requests/${encodeURIComponent(dupId)}`} onClick={onClose} className="mt-1 inline-flex items-center gap-1 font-mono font-semibold text-primary hover:underline" data-testid="duplicate-link">
                Open {dupId} <ExternalLink size={11} />
              </Link>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 pt-3">
          {missing && <span className="mr-auto text-ui-2xs text-muted-foreground" data-testid="create-missing">{missing}</span>}
          <Button onClick={onClose} disabled={!!busy}>Cancel</Button>
          <Button onClick={() => void create(false)} disabled={!!missing || !!busy} data-testid="save-draft">{busy === "draft" ? "Saving…" : "Save draft"}</Button>
          <Button type="submit" variant="cta" icon={<Send size={13} />} disabled={!!missing || !!busy} data-testid="submit-request">{busy === "submit" ? "Submitting…" : "Submit for approval"}</Button>
        </div>
      </div>
    </form>
  );
}
