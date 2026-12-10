import { motion } from "framer-motion";
import { LoaderCircle, MessageCircleQuestion, MessageSquare } from "lucide-react";
import { DragEvent, KeyboardEvent } from "react";
import { Avatar, Lane, Money, StatusBadge } from "../../components/domain";
import { RoutingWarningIcon, SafePriority, SafeSla, StageProgress, WaveChip } from "../../features/requests/Badges";
import type { BoardCard as Card, WaveSummary } from "../../lib/types";

function daysLabel(d: number): string {
  if (!Number.isFinite(d) || d < 1) return "today";
  return `${Math.round(d)}d`;
}

/** One request on the board: id, title, lane, value, priority, assignee, SLA, comments, routing notes, stage progress. */
export function BoardCard({ card, waves, flashKey, checking, dimmed, onOpen, onDragStart, onDragEnd }: {
  card: Card;
  waves: WaveSummary[];
  flashKey?: number;
  checking?: boolean;
  dimmed?: boolean;
  onOpen: () => void;
  onDragStart: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
}) {
  const who = card.current_assignee ?? card.requester;
  const closed = card.column === "CLOSED";
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); }
  };
  return (
    <div draggable={!checking} onDragStart={onDragStart} onDragEnd={onDragEnd} data-testid="board-card" data-request-id={card.request_id} data-column={card.column}
      className={`transition-opacity ${dimmed ? "opacity-40" : ""}`}>
      <motion.div role="button" tabIndex={0} onClick={onOpen} onKeyDown={onKey} aria-label={`Open ${card.request_id}: ${card.title}`}
        whileHover={{ y: -2 }} whileTap={{ scale: 0.99 }} transition={{ type: "spring", stiffness: 500, damping: 30 }}
        className={`glass card-hover relative cursor-pointer select-none overflow-hidden rounded-lg p-2.5 ${card.sla_state === "breached" ? "border-destructive/50" : ""}`}>
        {flashKey ? (
          <motion.span key={flashKey} aria-hidden="true" data-testid="card-flash" className="pointer-events-none absolute inset-0 rounded-lg bg-primary/15 ring-2 ring-inset ring-primary"
            initial={{ opacity: 1 }} animate={{ opacity: 0 }} transition={{ duration: 2.4, ease: "easeOut" }} />
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-ui-2xs font-semibold text-muted-foreground">{card.request_id}</span>
          <span className="flex items-center gap-1.5">
            <RoutingWarningIcon warnings={card.routing_warnings} />
            <SafePriority priority={card.priority} />
          </span>
        </div>
        <div className="mt-1 line-clamp-2 text-ui-sm font-semibold leading-snug" title={card.title}>{card.title}</div>
        <div className="mt-1.5"><Lane from={card.source_location} to={card.dest_location} compact /></div>
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <Money value={card.value_usd} className="text-ui-sm font-medium" />
          <WaveChip waveId={card.wave_id} waves={waves} />
        </div>
        {closed ? <div className="mt-2"><StatusBadge status={card.status} /></div> : (
          <div className="mt-2"><StageProgress done={card.stages_done} current={card.current_stage} /></div>
        )}
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <span title={card.current_assignee ? `With ${card.current_assignee.display_name}` : `Requester: ${card.requester.display_name}`}
              className={card.current_assignee ? "" : "opacity-60"}><Avatar person={who} size={22} /></span>
            <SafeSla state={card.sla_state} dueAt={card.sla_due_at} compact />
          </span>
          <span className="flex items-center gap-2 text-ui-2xs text-muted-foreground">
            {card.open_questions > 0 && (
              <span className="inline-flex items-center gap-0.5 font-semibold text-warning" title={`${card.open_questions} open question${card.open_questions === 1 ? "" : "s"}`} data-testid="open-questions">
                <MessageCircleQuestion size={12} />{card.open_questions}
              </span>
            )}
            {card.comment_count > 0 && (
              <span className="inline-flex items-center gap-0.5" title={`${card.comment_count} comment${card.comment_count === 1 ? "" : "s"}`} data-testid="comment-count">
                <MessageSquare size={11} />{card.comment_count}
              </span>
            )}
            <span className="font-mono" title="Time in this column">{daysLabel(card.days_in_column)}</span>
          </span>
        </div>
        {checking && (
          <span className="absolute inset-0 grid place-items-center bg-background/60 text-ui-2xs font-semibold" role="status">
            <span className="inline-flex items-center gap-1.5"><LoaderCircle size={13} className="animate-spin" /> Checking…</span>
          </span>
        )}
      </motion.div>
    </div>
  );
}
