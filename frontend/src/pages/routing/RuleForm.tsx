// Add / edit a routing rule: a governed write (PUT with expected_version, or POST) with a required reason.
import { RefreshCw, Save } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { StageBadge, STAGE_LABEL, STAGES } from "../../components/domain";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { ApiError, apiPost, apiPut } from "../../lib/api";
import type { RoutingRule, Stage } from "../../lib/types";
import { Dialog, Field, FormError, INPUT, ReasonField } from "./govern-ui";
import { optionLists, specificity, valueBand } from "./routing-meta";

interface Draft {
  rule_id: string;
  stage: Stage;
  franchise: string;
  source_region: string;
  dest_region: string;
  min_value_usd: string;
  max_value_usd: string;
  approver_email: string;
  backup_email: string;
  sla_hours: string;
  priority: string;
  active: boolean;
  notes: string;
}

const PREFIX: Record<Stage, string> = { FINANCE: "RR-FIN", TRADE: "RR-TRD", IBP: "RR-IBP" };

/** Next free id for the stage (RR-FIN-021 after RR-FIN-020). */
export function suggestRuleId(stage: Stage, rules: RoutingRule[]): string {
  const p = PREFIX[stage];
  const n = rules.map((r) => (r.rule_id.startsWith(`${p}-`) ? Number(r.rule_id.slice(p.length + 1)) : NaN)).filter(Number.isFinite);
  return `${p}-${String((n.length ? Math.max(...n) : 0) + 1).padStart(3, "0")}`;
}

const FIELD_LABEL: Record<string, string> = {
  stage: "stage", franchise: "franchise", source_region: "source region", dest_region: "destination region", min_value_usd: "minimum value",
  max_value_usd: "maximum value", approver_email: "approver", backup_email: "backup", sla_hours: "SLA", priority: "priority", active: "active", notes: "notes",
};

function draftOf(rule: RoutingRule | null, stage: Stage, rules: RoutingRule[], defaultSla: number): Draft {
  if (rule) {
    return {
      rule_id: rule.rule_id, stage: rule.stage, franchise: rule.franchise || "*", source_region: rule.source_region || "*", dest_region: rule.dest_region || "*",
      min_value_usd: String(rule.min_value_usd ?? 0), max_value_usd: rule.max_value_usd === null || rule.max_value_usd === undefined ? "" : String(rule.max_value_usd),
      approver_email: rule.approver_email, backup_email: rule.backup_email ?? "", sla_hours: String(rule.sla_hours), priority: String(rule.priority),
      active: rule.active, notes: rule.notes ?? "",
    };
  }
  return { rule_id: suggestRuleId(stage, rules), stage, franchise: "*", source_region: "*", dest_region: "*", min_value_usd: "0", max_value_usd: "",
    approver_email: "", backup_email: "", sla_hours: String(defaultSla), priority: "100", active: true, notes: "" };
}

/** The request body fields (shared by POST and PUT). */
function fieldsOf(d: Draft) {
  return {
    stage: d.stage, franchise: d.franchise, source_region: d.source_region, dest_region: d.dest_region,
    min_value_usd: Number(d.min_value_usd || 0), max_value_usd: d.max_value_usd.trim() === "" ? null : Number(d.max_value_usd),
    approver_email: d.approver_email, backup_email: d.backup_email || null, sla_hours: Number(d.sla_hours), priority: Number(d.priority),
    active: d.active, notes: d.notes.trim(),
  };
}

function validate(d: Draft, mode: "create" | "edit", rules: RoutingRule[]): Partial<Record<keyof Draft, string>> {
  const e: Partial<Record<keyof Draft, string>> = {};
  if (mode === "create") {
    if (!/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(d.rule_id)) e.rule_id = "Use capitals, digits and dashes, e.g. RR-FIN-021.";
    else if (rules.some((r) => r.rule_id === d.rule_id)) e.rule_id = "That rule id already exists.";
  }
  if (!d.approver_email) e.approver_email = "Pick the approver.";
  if (d.backup_email && d.backup_email === d.approver_email) e.backup_email = "The backup must be someone else.";
  const min = Number(d.min_value_usd || 0);
  if (!Number.isFinite(min) || min < 0) e.min_value_usd = "Zero or more.";
  if (d.max_value_usd.trim() !== "") {
    const max = Number(d.max_value_usd);
    if (!Number.isFinite(max) || max <= min) e.max_value_usd = "Above the minimum (or empty for no upper bound).";
  }
  const sla = Number(d.sla_hours);
  if (!Number.isInteger(sla) || sla < 1 || sla > 720) e.sla_hours = "Whole hours, 1–720.";
  const pr = Number(d.priority);
  if (!Number.isInteger(pr) || pr < 0 || pr > 10000) e.priority = "Whole number, 0–10000 (lower wins).";
  return e;
}

export function RuleForm({ open, rule, initialStage = "FINANCE", rules, onClose, onSaved, onReload }: {
  open: boolean;
  /** null = add a new rule */
  rule: RoutingRule | null;
  initialStage?: Stage;
  rules: RoutingRule[];
  onClose: () => void;
  onSaved: (saved: RoutingRule, mode: "create" | "edit") => void;
  onReload: () => void;
}) {
  const { people, reference } = useAppState();
  const mode = rule ? "edit" : "create";
  const slaOf = (s: Stage) => reference?.stages.find((x) => x.stage === s)?.default_sla_hours ?? (s === "IBP" ? 24 : 48);
  const [d, setD] = useState<Draft>(() => draftOf(rule, initialStage, rules, slaOf(initialStage)));
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!open) return;
    setD(draftOf(rule, initialStage, rules, slaOf(initialStage)));
    setReason("");
    setTried(false);
    setError(null);
    // re-seed only when the dialog opens or the target changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, rule?.rule_id, rule?.version, initialStage]);

  const { franchises, regions } = optionLists(reference, rules);
  const errors = validate(d, mode, rules);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  // approvers of the stage's function; the current (possibly inactive) people stay selectable so nothing is lost
  const pool = useMemo(() => people.filter((p) => p.function === d.stage).sort((a, b) => a.display_name.localeCompare(b.display_name)), [people, d.stage]);
  const keep = (email: string) => (email && !pool.some((p) => p.email === email) ? [email] : []);
  const approverName = (email: string) => (rule?.approver?.email === email ? rule.approver.display_name : email.split("@")[0]);

  const changed = useMemo(() => {
    if (!rule) return [];
    const before = fieldsOf(draftOf(rule, rule.stage, rules, rule.sla_hours));
    const after = fieldsOf(d);
    return (Object.keys(after) as (keyof typeof after)[]).filter((k) => before[k] !== after[k]).map((k) => FIELD_LABEL[k] ?? k);
  }, [rule, d, rules]);

  const submit = async () => {
    setTried(true);
    if (Object.keys(errors).length || !reason.trim()) return;
    if (mode === "edit" && changed.length === 0) { setError(new ApiError(400, "Nothing changed yet.", "validation")); return; }
    setBusy(true);
    setError(null);
    try {
      const saved = rule
        ? await apiPut<RoutingRule>(`/routing/rules/${encodeURIComponent(rule.rule_id)}`, { ...fieldsOf(d), expected_version: rule.version, reason: reason.trim() })
        : await apiPost<RoutingRule>("/routing/rules", { rule_id: d.rule_id, ...fieldsOf(d), reason: reason.trim() });
      onSaved(saved, mode);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const conflict = error instanceof ApiError && error.status === 409 && error.code === "version_conflict";
  const err = (k: keyof Draft) => (tried ? errors[k] ?? null : null);
  const regionOptions = (
    <>
      <option value="*">Any region (*)</option>
      {regions.map((r) => <option key={r} value={r}>{r}</option>)}
    </>
  );
  return (
    <Dialog open={open} onClose={onClose} side="right" width={600} testId="rule-form"
      title={rule ? <span className="inline-flex items-center gap-2">Edit <span className="font-mono">{rule.rule_id}</span> <StageBadge stage={rule.stage} /></span> : "Add a routing rule"}
      subtitle={rule ? `Version ${rule.version} · saving creates version ${rule.version + 1}; the previous one stays in the history.` : "The rule is live as soon as it is saved — the tester previews its effect first."}
      footer={
        <>
          {conflict && <Button size="sm" variant="ghost" icon={<RefreshCw size={13} />} onClick={() => { onReload(); onClose(); }}>Reload rules</Button>}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<Save size={14} />} disabled={busy} onClick={() => void submit()} data-testid="rule-save">
            {busy ? "Saving…" : rule ? "Save new version" : "Add rule"}
          </Button>
        </>
      }>
      <div className="grid gap-3.5 sm:grid-cols-2">
        {mode === "create" && (
          <>
            <Field label="Rule id" error={err("rule_id")} hint="Suggested from the stage's last id.">
              {(id) => <input id={id} value={d.rule_id} onChange={(e) => set("rule_id", e.target.value.toUpperCase())} className={`${INPUT} font-mono`} />}
            </Field>
            <Field label="Stage">
              {(id) => (
                <select id={id} value={d.stage} className={INPUT} onChange={(e) => {
                  const s = e.target.value as Stage;
                  setD((x) => ({ ...x, stage: s, rule_id: suggestRuleId(s, rules), approver_email: "", backup_email: "", sla_hours: String(slaOf(s)) }));
                }}>
                  {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
                </select>
              )}
            </Field>
          </>
        )}
        <Field label="Franchise">
          {(id) => (
            <select id={id} value={d.franchise} onChange={(e) => set("franchise", e.target.value)} className={INPUT}>
              <option value="*">Any franchise (*)</option>
              {[...new Set([...franchises, ...(d.franchise !== "*" ? [d.franchise] : [])])].map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Source region">{(id) => <select id={id} value={d.source_region} onChange={(e) => set("source_region", e.target.value)} className={INPUT}>{regionOptions}</select>}</Field>
          <Field label="Dest. region">{(id) => <select id={id} value={d.dest_region} onChange={(e) => set("dest_region", e.target.value)} className={INPUT}>{regionOptions}</select>}</Field>
        </div>
        <Field label="Minimum value (USD, inclusive)" error={err("min_value_usd")}>
          {(id) => <input id={id} type="number" min={0} step={1000} value={d.min_value_usd} onChange={(e) => set("min_value_usd", e.target.value)} className={`${INPUT} font-mono`} />}
        </Field>
        <Field label="Maximum value (USD, exclusive)" error={err("max_value_usd")} hint="Empty = no upper bound.">
          {(id) => <input id={id} type="number" min={0} step={1000} value={d.max_value_usd} onChange={(e) => set("max_value_usd", e.target.value)} className={`${INPUT} font-mono`} placeholder="no upper bound" />}
        </Field>
        <Field label="Approver" error={err("approver_email")} hint={pool.length ? `${STAGE_LABEL[d.stage]} people in the directory.` : "No active people for this stage in the directory yet (Admin › People)."}>
          {(id) => (
            <select id={id} value={d.approver_email} onChange={(e) => set("approver_email", e.target.value)} className={INPUT} data-testid="approver-select">
              <option value="">Choose…</option>
              {keep(d.approver_email).map((e) => <option key={e} value={e}>{approverName(e)} (inactive / not in directory)</option>)}
              {pool.map((p) => <option key={p.email} value={p.email}>{p.display_name} — {p.title}{p.out_of_office ? " (out of office)" : ""}</option>)}
            </select>
          )}
        </Field>
        <Field label="Backup" error={err("backup_email")} hint="Used when the approver is inactive or away without a delegate.">
          {(id) => (
            <select id={id} value={d.backup_email} onChange={(e) => set("backup_email", e.target.value)} className={INPUT} data-testid="backup-select">
              <option value="">No backup</option>
              {keep(d.backup_email).map((e) => <option key={e} value={e}>{e.split("@")[0]} (inactive / not in directory)</option>)}
              {pool.map((p) => <option key={p.email} value={p.email}>{p.display_name} — {p.title}</option>)}
            </select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="SLA (hours)" error={err("sla_hours")}>
            {(id) => <input id={id} type="number" min={1} value={d.sla_hours} onChange={(e) => set("sla_hours", e.target.value)} className={`${INPUT} font-mono`} />}
          </Field>
          <Field label="Priority" error={err("priority")} hint="Lower wins.">
            {(id) => <input id={id} type="number" min={0} value={d.priority} onChange={(e) => set("priority", e.target.value)} className={`${INPUT} font-mono`} />}
          </Field>
        </div>
        <label className="flex items-center gap-2 self-end pb-2 text-ui-sm font-semibold">
          <input type="checkbox" checked={d.active} onChange={(e) => set("active", e.target.checked)} className="h-4 w-4 accent-[hsl(var(--primary))]" />
          Active (the engine uses it)
        </label>
        <Field label="Notes" className="sm:col-span-2" hint="Why the rule exists — shown to every approver it routes to.">
          {(id) => <textarea id={id} rows={2} maxLength={500} value={d.notes} onChange={(e) => set("notes", e.target.value)} className={`${INPUT} resize-y`} />}
        </Field>
      </div>
      <div className="mt-3 rounded-lg border border-border/80 bg-muted/40 px-3 py-2 text-ui-xs text-muted-foreground" data-testid="rule-summary">
        Matches <b className="text-foreground">{d.franchise === "*" ? "any franchise" : d.franchise}</b> shipped from <b className="text-foreground">{d.source_region === "*" ? "any region" : d.source_region}</b> to{" "}
        <b className="text-foreground">{d.dest_region === "*" ? "any region" : d.dest_region}</b>, <b className="text-foreground">{valueBand(Number(d.min_value_usd || 0), d.max_value_usd.trim() === "" ? null : Number(d.max_value_usd))}</b>
        {" "}· priority <span className="font-mono">{d.priority}</span> · specificity <span className="font-mono">{specificity({ ...d, min_value_usd: Number(d.min_value_usd || 0), max_value_usd: d.max_value_usd.trim() === "" ? null : Number(d.max_value_usd) })}</span>
        {rule && <> · {changed.length ? <>changing <b className="text-foreground">{changed.join(", ")}</b></> : "no changes yet"}</>}
      </div>
      <div className="mt-3.5 space-y-3">
        <ReasonField value={reason} onChange={setReason} showError={tried} placeholder="e.g. The approver moved to Treasury; the franchise controller owns these moves now" />
        <FormError error={error} conflictText="This rule changed since you opened it (someone saved a newer version). Reload the rules and apply your change again." />
      </div>
    </Dialog>
  );
}
