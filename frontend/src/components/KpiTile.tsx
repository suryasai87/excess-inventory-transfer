import { motion } from "framer-motion";
import { ArrowDownRight, ArrowUpRight, Info, Minus } from "lucide-react";
import { ReactNode } from "react";
import { Link } from "react-router-dom";
import { formatValue, FormatKind, pts } from "../lib/format";
import { Skeleton } from "./Skeleton";
import { Sparkline } from "./Sparkline";
import { Tooltip } from "./Tooltip";

export interface KpiTileProps {
  label: string;
  value: number | null | undefined;
  format?: FormatKind;
  /** How the number is computed (tooltip). */
  definition?: string;
  /** Change vs a reference, in the value's own units (ratios → shown as pts). */
  delta?: number | null;
  deltaFormat?: FormatKind;
  /** Which direction is good (colours the delta). */
  goodWhen?: "up" | "down";
  deltaLabel?: string;
  hint?: ReactNode;
  icon?: ReactNode;
  loading?: boolean;
  /** Deep link (makes the tile clickable). */
  to?: string;
  emphasis?: boolean;
  tone?: "default" | "warning" | "danger" | "success";
  spark?: (number | null)[];
  testId?: string;
}

const TONE_RING: Record<NonNullable<KpiTileProps["tone"]>, string> = {
  default: "",
  warning: "border-warning/45",
  danger: "border-destructive/45",
  success: "border-success/40",
};

/** KPI tile: value, definition tooltip, delta vs a reference, optional sparkline. */
export function KpiTile(p: KpiTileProps) {
  const fmt = p.format ?? "num";
  const dFmt = p.deltaFormat ?? (fmt === "pct" ? "pts" : fmt);
  const hasDelta = typeof p.delta === "number" && Number.isFinite(p.delta);
  const good = p.goodWhen ?? "up";
  const dir = !hasDelta || Math.abs(p.delta!) < 1e-9 ? 0 : p.delta! > 0 ? 1 : -1;
  const isGood = dir === 0 ? null : (dir > 0) === (good === "up");
  const deltaText = hasDelta ? (dFmt === "pts" ? pts(p.delta) : `${p.delta! > 0 ? "+" : ""}${formatValue(p.delta, dFmt)}`) : null;

  return (
    <motion.div whileHover={p.to ? { y: -2 } : undefined} transition={{ type: "spring", stiffness: 520, damping: 30 }}
      data-testid={p.testId ?? "kpi-tile"} data-emphasis={p.emphasis ? "true" : undefined}
      className={`glass relative flex h-full min-h-[104px] flex-col justify-between gap-2 rounded-xl p-3.5 ${p.to ? "card-hover" : ""} ${TONE_RING[p.tone ?? "default"]} ${p.emphasis ? "ring-1 ring-primary/55 shadow-[0_0_28px_hsl(var(--primary)/0.12)]" : ""}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {p.icon && <span className="shrink-0 text-muted-foreground">{p.icon}</span>}
          {p.to ? (
            <Link to={p.to} className="line-clamp-2 text-ui-xs font-semibold uppercase leading-tight tracking-wide text-muted-foreground outline-none after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-ring">{p.label}</Link>
          ) : (
            <span className="line-clamp-2 text-ui-xs font-semibold uppercase leading-tight tracking-wide text-muted-foreground">{p.label}</span>
          )}
        </div>
        {p.definition && (
          <div className="relative z-[1] shrink-0">
            <Tooltip width={300} content={<span className="block leading-relaxed">{p.definition}</span>}>
              <button type="button" aria-label={`Definition of ${p.label}`} className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
                <Info size={13} />
              </button>
            </Tooltip>
          </div>
        )}
      </div>
      {p.loading ? <Skeleton className="h-8 w-24" /> : (
        <div className="flex items-end justify-between gap-2">
          <div className="num text-ui-3xl font-medium leading-none tracking-tight" data-testid="kpi-value">{formatValue(p.value, fmt)}</div>
          {p.spark && p.spark.length > 1 && <Sparkline values={p.spark} width={84} height={28} label={`${p.label} trend`} />}
        </div>
      )}
      <div className="flex min-h-[18px] flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-2xs text-muted-foreground">
        {deltaText && !p.loading && (
          <span data-testid="kpi-delta" className={`inline-flex items-center gap-0.5 font-mono font-medium ${isGood === null ? "" : isGood ? "text-success" : "text-destructive"}`}>
            {dir > 0 ? <ArrowUpRight size={12} /> : dir < 0 ? <ArrowDownRight size={12} /> : <Minus size={12} />}
            {deltaText}
          </span>
        )}
        {deltaText && p.deltaLabel && !p.loading && <span>{p.deltaLabel}</span>}
        {p.hint && <span className="truncate">{p.hint}</span>}
      </div>
    </motion.div>
  );
}
