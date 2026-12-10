import { motion } from "framer-motion";
import { FilePlus2, Hourglass } from "lucide-react";
import { Link } from "react-router-dom";
import { Lane, Money } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import { num } from "../../lib/format";
import type { Opportunity } from "../../lib/types";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The best-scoring recommended moves; one click raises a request (NewRequestModal) or opens the live one. */
export function TopOpportunities({ rows, onCreate, disabled, disabledReason }: {
  rows: Opportunity[];
  onCreate: (o: Opportunity) => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  if (!rows.length) return <EmptyState compact title="No recommended moves" message="Gold has no excess position matched to a shortfall right now." />;
  return (
    <ul className="space-y-2" data-testid="top-opportunities">
      {rows.map((o, i) => (
        <motion.li key={o.opportunity_id} data-testid="top-opportunity" data-opportunity={o.opportunity_id}
          initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: "easeOut", delay: 0.04 * i }}
          className="rounded-lg border border-border/70 bg-card/40 p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate text-ui-sm font-semibold" title={o.product_name}>{o.product_name}</div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-2xs text-muted-foreground">
                <span className="font-mono">{o.sku}</span>
                <span>{o.franchise}</span>
                <Lane from={o.source_location} to={o.dest_location} fromRegion={o.source_region} toRegion={o.dest_region} />
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-ui-2xs uppercase tracking-wide text-muted-foreground">Net benefit</div>
              <Money value={o.net_benefit_usd} className="text-ui-md font-semibold text-success" />
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ui-2xs text-muted-foreground">
              <span>Score <span className="num font-semibold text-foreground">{isNum(o.score) ? num(o.score) : "—"}</span></span>
              <span><span className="num font-semibold text-foreground">{num(o.transferable_units)}</span> units</span>
              {isNum(o.months_to_expiry) && (
                <span className={`inline-flex items-center gap-1 ${o.months_to_expiry < 9 ? "font-semibold text-destructive" : ""}`}>
                  <Hourglass size={11} /> {num(o.months_to_expiry, 1)} mo to expiry
                </span>
              )}
            </div>
            {o.request_id ? (
              <span className="inline-flex items-center gap-2">
                {o.request_status && <StatusChip status={o.request_status} />}
                <Link to={`/requests/${o.request_id}`} className="font-mono text-ui-xs font-semibold text-primary hover:underline" data-testid="request-link">{o.request_id}</Link>
              </span>
            ) : (
              <Button size="sm" variant="primary" icon={<FilePlus2 size={13} />} onClick={() => onCreate(o)} disabled={disabled} title={disabled ? disabledReason : undefined}>
                Create request
              </Button>
            )}
          </div>
        </motion.li>
      ))}
    </ul>
  );
}
