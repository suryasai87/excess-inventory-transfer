// Small visuals used by the Excess Inventory tabs.
import { Hourglass, ShieldAlert, ShieldCheck, ShieldX } from "lucide-react";
import { useId } from "react";
import { Tooltip } from "../../components/Tooltip";
import { num } from "../../lib/format";

export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Expiry under this many months is flagged red (matches the gold "expiry risk" story). */
export const EXPIRY_RED_MONTHS = 9;

/** Native select with a visible label (accessible; string values). */
export function FilterSelect({ label, name, value, options, onChange, allLabel = "All" }: {
  label: string;
  name: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
  allLabel?: string;
}) {
  const id = useId();
  return (
    <div className="flex min-w-[9rem] flex-col gap-1">
      <label htmlFor={id} className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">{label}</label>
      <select id={id} name={name} value={value} onChange={(e) => onChange(e.target.value)}
        className="h-8 rounded-lg border border-border bg-card/70 px-2 text-ui-xs font-medium text-foreground outline-none hover:border-foreground/30 focus:border-ring">
        <option value="">{allLabel}</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
        {value && !options.includes(value) && <option value={value}>{value}</option>}
      </select>
    </div>
  );
}

/** 0–100 score as a small ring. */
export function ScoreRing({ score, size = 34 }: { score: number | null | undefined; size?: number }) {
  const v = isNum(score) ? Math.max(0, Math.min(100, score)) : null;
  const r = (size - 5) / 2;
  const c = 2 * Math.PI * r;
  const color = v === null ? "hsl(var(--muted-foreground))" : v >= 75 ? "hsl(var(--success))" : v >= 50 ? "hsl(var(--primary))" : "hsl(var(--warning))";
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }} title={v === null ? "No score" : `Score ${num(v)} / 100`} data-testid="score">
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="hsl(var(--muted))" strokeWidth={3} />
        {v !== null && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} />}
      </svg>
      <span className="num absolute text-[10px] font-bold">{v === null ? "—" : num(v)}</span>
    </span>
  );
}

/** Days of supply as a bar against the SKU's target (a tick), on a shared scale. */
export function DosBar({ value, target, max, color, label }: { value: number | null | undefined; target?: number | null; max: number; color: string; label: string }) {
  const v = isNum(value) ? value : null;
  const m = Math.max(1, max);
  return (
    <div className="flex items-center gap-1.5" role="img" aria-label={`${label}: ${v === null ? "unknown" : `${num(v)} days of supply`}${isNum(target) ? `, target ${num(target)}` : ""}`}>
      <span className="relative h-1.5 w-20 shrink-0 overflow-visible rounded-full bg-muted">
        {v !== null && <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.min(100, (v / m) * 100)}%`, background: color }} />}
        {isNum(target) && <span className="absolute -top-1 h-3.5 w-0.5 rounded bg-foreground/70" style={{ left: `${Math.min(100, (target / m) * 100)}%` }} data-testid="dos-target" />}
      </span>
      <span className="num w-11 text-right text-ui-2xs">{v === null ? "—" : `${num(v)} d`}</span>
    </div>
  );
}

/** Source → destination days of supply with the SKU target. */
export function DosPair({ source, dest, target }: { source: number | null | undefined; dest: number | null | undefined; target: number | null | undefined }) {
  const max = Math.max(isNum(source) ? source : 0, isNum(dest) ? dest : 0, isNum(target) ? target : 0);
  return (
    <Tooltip width={260} content={
      <span className="block space-y-1">
        <span className="block font-semibold">Days of supply</span>
        <span className="block">Source holds <b className="num">{isNum(source) ? num(source) : "—"} d</b>, destination <b className="num">{isNum(dest) ? num(dest) : "—"} d</b>.</span>
        {isNum(target) ? <span className="block text-muted-foreground">Target for this SKU: {num(target)} d (the tick).</span> : <span className="block text-muted-foreground">Target days of supply not available for this SKU.</span>}
      </span>
    }>
      <span className="flex flex-col gap-1" tabIndex={0} data-testid="dos-pair">
        <DosBar value={source} target={target} max={max} color="hsl(var(--warning))" label="Source" />
        <DosBar value={dest} target={target} max={max} color="hsl(var(--info))" label="Destination" />
      </span>
    </Tooltip>
  );
}

/** Months to the earliest batch expiry — red under 9 months. */
export function Expiry({ months }: { months: number | null | undefined }) {
  if (!isNum(months)) return <span className="text-muted-foreground">—</span>;
  const red = months < EXPIRY_RED_MONTHS;
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap font-mono text-ui-xs ${red ? "font-semibold text-destructive" : ""}`} data-testid="expiry" data-red={red ? "true" : "false"}>
      {red && <Hourglass size={11} aria-hidden="true" />}{num(months, 1)} mo
    </span>
  );
}

/** Registration in the destination country + export classification, each with a plain-language tooltip. */
export function ComplianceFlags({ registered, exportClass }: { registered: boolean | null | undefined; exportClass: string | null | undefined }) {
  const ec = exportClass || null;
  const controlled = !!ec && ec.toUpperCase() !== "EAR99";
  return (
    <span className="flex flex-wrap items-center gap-1">
      {registered === false ? (
        <Tooltip width={260} content="This SKU is not registered in the destination country — Trade compliance will block the move until it is.">
          <span tabIndex={0} data-testid="flag-unregistered" className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-destructive/40 bg-destructive/10 px-1.5 py-px text-ui-2xs font-bold text-destructive">
            <ShieldX size={11} /> Not registered
          </span>
        </Tooltip>
      ) : registered === true ? (
        <Tooltip width={240} content="Registered in the destination country — no registration hold expected at Trade compliance.">
          <span tabIndex={0} data-testid="flag-registered" className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-success/35 bg-success/10 px-1.5 py-px text-ui-2xs font-bold text-success">
            <ShieldCheck size={11} /> Registered
          </span>
        </Tooltip>
      ) : null}
      {ec && (
        <Tooltip width={260} content={controlled
          ? `Export classification ${ec} is controlled — Trade compliance checks the licence before the move can go to IBP.`
          : `${ec}: no export licence needed for this SKU.`}>
          <span tabIndex={0} data-testid="flag-export" data-controlled={controlled ? "true" : "false"}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-px font-mono text-ui-2xs font-bold ${controlled ? "border-violet/40 bg-violet/12 text-violet" : "border-border bg-muted text-muted-foreground"}`}>
            {controlled && <ShieldAlert size={11} />}{ec}
          </span>
        </Tooltip>
      )}
    </span>
  );
}

/** Sortable column header button. */
export function SortHeader({ label, active, dir, onClick, align = "left", title }: { label: string; active: boolean; dir: "asc" | "desc"; onClick: () => void; align?: "left" | "right"; title?: string }) {
  return (
    <th scope="col" title={title} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
      className={`whitespace-nowrap border-b border-border px-2.5 py-2 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground ${align === "right" ? "text-right" : "text-left"}`}>
      <button type="button" onClick={onClick} className={`inline-flex items-center gap-1 hover:text-foreground ${active ? "text-foreground" : ""}`}>
        {label}<span aria-hidden="true" className={active ? "" : "opacity-30"}>{active ? (dir === "asc" ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>
  );
}
