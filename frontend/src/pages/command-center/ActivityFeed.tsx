import { AnimatePresence, motion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import {
  AtSign, Ban, BellRing, CalendarRange, CircleCheck, CircleDot, CircleX, FilePlus2, MessageCircleQuestion, MessageSquare,
  MessageSquareReply, PackageCheck, Route, Send, Shuffle, Truck,
} from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { Avatar } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { useLive } from "../../context/Live";
import { ago, humanize } from "../../lib/format";
import type { ActivityEvent } from "../../lib/types";

interface KindStyle { label: string; icon: LucideIcon; color: string }

const KIND: Record<string, KindStyle> = {
  create: { label: "Created", icon: FilePlus2, color: "hsl(var(--muted-foreground))" },
  created: { label: "Created", icon: FilePlus2, color: "hsl(var(--muted-foreground))" },
  submit: { label: "Submitted", icon: Send, color: "hsl(var(--primary))" },
  approve: { label: "Approved", icon: CircleCheck, color: "hsl(var(--success))" },
  reject: { label: "Rejected", icon: CircleX, color: "hsl(var(--destructive))" },
  request_info: { label: "Info requested", icon: MessageCircleQuestion, color: "hsl(var(--warning))" },
  provide_info: { label: "Info provided", icon: MessageSquareReply, color: "hsl(var(--info))" },
  reroute: { label: "Rerouted", icon: Shuffle, color: "hsl(var(--violet))" },
  auto_reroute: { label: "Auto-corrected", icon: Route, color: "hsl(var(--violet))" },
  nudge: { label: "Nudged", icon: BellRing, color: "hsl(var(--warning))" },
  send_to_sap: { label: "Sent to SAP (simulated)", icon: Truck, color: "hsl(var(--stage-sap))" },
  goods_issue: { label: "Goods issued (simulated)", icon: Truck, color: "hsl(var(--stage-sap))" },
  goods_receipt: { label: "Received", icon: PackageCheck, color: "hsl(var(--success))" },
  cancel: { label: "Cancelled", icon: Ban, color: "hsl(var(--muted-foreground))" },
  assign_wave: { label: "Planned", icon: CalendarRange, color: "hsl(var(--primary))" },
  comment: { label: "Comment", icon: MessageSquare, color: "hsl(var(--info))" },
  mention: { label: "Mention", icon: AtSign, color: "hsl(var(--info))" },
};

function styleOf(kind: string | null | undefined): KindStyle {
  const k = (kind ?? "").toLowerCase();
  return KIND[k] ?? { label: humanize(kind ?? "event"), icon: CircleDot, color: "hsl(var(--muted-foreground))" };
}

/** Server history + live events, de-duplicated by id, newest first. */
export function mergeEvents(history: ActivityEvent[] | null | undefined, live: ActivityEvent[], limit = 12): ActivityEvent[] {
  const byId = new Map<number, ActivityEvent>();
  for (const e of [...(history ?? []), ...live]) {
    if (e && typeof e.event_id === "number") byId.set(e.event_id, e);
  }
  return [...byId.values()]
    .sort((a, b) => b.event_id - a.event_id)
    .slice(0, limit);
}

/** Recent activity: the overview's last events merged with the live feed; new events slide in on top. */
export function ActivityFeed({ history, limit = 12 }: { history: ActivityEvent[] | null | undefined; limit?: number }) {
  const live = useLive();
  const events = useMemo(() => mergeEvents(history, live.events, limit), [history, live.events, limit]);
  if (!events.length) return <EmptyState compact title="No activity yet" message="Approvals, comments and SAP events appear here as they happen." />;
  return (
    <ol className="relative space-y-1" data-testid="activity-feed" aria-live="polite">
      <AnimatePresence initial={false}>
        {events.map((e) => {
          const s = styleOf(e.kind);
          const Icon = s.icon;
          const name = e.actor?.display_name ?? "";
          const summary = e.summary || s.label.toLowerCase();
          // the server summary may already start with the actor's name — never print it twice
          const named = !!name && summary.toLowerCase().startsWith(name.toLowerCase());
          return (
            <motion.li key={e.event_id} layout data-testid="activity-item" data-event={e.event_id}
              initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              transition={{ duration: 0.4, ease: "easeOut" }}
              className="flex gap-2.5 rounded-lg px-2 py-2 hover:bg-accent/50">
              <span className="relative mt-0.5 shrink-0">
                <Avatar person={e.actor} size={26} />
                <span className="absolute -bottom-1 -right-1 grid h-4 w-4 place-items-center rounded-full ring-2 ring-background" style={{ background: s.color, color: "hsl(var(--background))" }}>
                  <Icon size={9} strokeWidth={3} />
                </span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-ui-xs leading-snug">
                  {named ? <span>{summary}</span> : (
                    <><span className="font-semibold">{name || "Someone"}</span>{" "}<span className="text-muted-foreground">{summary}</span></>
                  )}
                </span>
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-ui-2xs text-muted-foreground">
                  <span className="font-semibold" style={{ color: s.color }}>{s.label}</span>
                  {e.request_id && <Link to={`/requests/${e.request_id}`} className="font-mono text-primary hover:underline">{e.request_id}</Link>}
                  <span title={e.occurred_at}>{ago(e.occurred_at)}</span>
                </span>
              </span>
            </motion.li>
          );
        })}
      </AnimatePresence>
    </ol>
  );
}
