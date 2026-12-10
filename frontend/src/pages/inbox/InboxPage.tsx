// My Inbox — everything waiting for the acting identity: approvals (SLA-sorted, breached first, quick approve),
// information requests to answer, and @mentions. Rows open the request drawer (?open=XFER-…).
import { AtSign, Check, CheckCheck, Inbox as InboxIcon, MessageCircleQuestion, Reply, UserRoundCheck } from "lucide-react";
import { ReactNode, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Avatar, Lane, Money, STAGE_SHORT, StageBadge } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { PageHeader } from "../../components/PageHeader";
import { Skeleton } from "../../components/Skeleton";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { useLiveReload } from "../../context/Live";
import { ActionDialog, doneMessage } from "../../features/requests/ActionDialog";
import { AssignedViaBadge, RoutingWarningIcon, SafePriority, SafeSla } from "../../features/requests/Badges";
import { actingName } from "../../features/requests/labels";
import { normalizeInbox, normalizeSummary } from "../../features/requests/normalize";
import { RequestDrawer } from "../../features/requests/RequestDrawer";
import { ToastViewport, useToasts } from "../../features/requests/Toast";
import { useApi } from "../../hooks/useApi";
import { apiPost } from "../../lib/api";
import { ago, dateTime } from "../../lib/format";
import type { Inbox, InboxItem, Notification, RequestSummary, SlaState, Stage } from "../../lib/types";

type TabId = "approvals" | "info" | "mentions";
const SLA_RANK: Record<SlaState, number> = { breached: 0, warning: 1, ok: 2, paused: 3, none: 4 };

function sortBySla(items: InboxItem[]): InboxItem[] {
  return [...items].sort((a, b) => {
    const sa = a.step?.sla_state ?? a.request.sla_state, sb = b.step?.sla_state ?? b.request.sla_state;
    const r = (SLA_RANK[sa] ?? 9) - (SLA_RANK[sb] ?? 9);
    if (r) return r;
    const da = a.step?.sla_due_at ?? a.request.sla_due_at ?? "9999", db = b.step?.sla_due_at ?? b.request.sla_due_at ?? "9999";
    return da.localeCompare(db);
  });
}

export default function InboxPage() {
  const { identityKey, me } = useAppState();
  const inbox = useApi<Inbox>("/inbox", [identityKey]);
  const data = useMemo(() => (inbox.data ? normalizeInbox(inbox.data) : null), [inbox.data]);
  useLiveReload(inbox.reload);
  const [sp, setSp] = useSearchParams();
  const rawTab = sp.get("tab");
  const tab: TabId = rawTab === "info" || rawTab === "mentions" ? rawTab : "approvals";
  const openId = sp.get("open");
  const set = (k: string, v: string | null, push = false) => setSp((prev) => { const n = new URLSearchParams(prev); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: !push });
  const { toasts, push, dismiss } = useToasts();
  const [quick, setQuick] = useState<{ item: InboxItem; key: number } | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const who = actingName(me);

  const approvals = useMemo(() => sortBySla(data?.approvals ?? []), [data]);
  const info = data?.info_requests ?? [];
  const mentions = data?.mentions ?? [];
  const unread = mentions.filter((m) => !m.read_at);
  const counts = data?.counts ?? { approvals: 0, info_requests: 0, mentions: 0, breached: 0 };

  const open = (id: string | null) => { if (id) set("open", id, true); };
  const markRead = async (ids: number[] | "all") => {
    try { await apiPost("/notifications/read", ids === "all" ? { all: true } : { ids }); }
    catch { push({ tone: "warning", title: "Couldn't mark as read", message: "The notification store did not answer — try again in a moment." }); }
    finally { inbox.reload(); }
  };

  const tabs: { id: TabId; label: string; icon: ReactNode; count: number; alert?: number }[] = [
    { id: "approvals", label: "Approvals", icon: <Check size={13} />, count: counts.approvals, alert: counts.breached },
    { id: "info", label: "Info requests", icon: <MessageCircleQuestion size={13} />, count: counts.info_requests },
    { id: "mentions", label: "Mentions", icon: <AtSign size={13} />, count: counts.mentions },
  ];

  return (
    <div data-testid="inbox-page">
      <PageHeader title="My Inbox" icon={<InboxIcon size={18} />} meta={inbox}
        why={`What is waiting for ${who} right now — approvals sorted by SLA (breached first), questions only you can answer, and @mentions. No more approvals stuck with the wrong person.`}>
        {me?.acting_as && (
          <p className="mt-2 inline-flex items-center gap-2 rounded-full border border-border bg-card/60 py-0.5 pl-0.5 pr-2.5 text-ui-xs" data-testid="acting-as">
            <Avatar person={me.acting_as} size={20} /> Acting as <span className="font-semibold">{me.acting_as.display_name}</span> <span className="text-muted-foreground">· {me.acting_as.title}</span>
          </p>
        )}
      </PageHeader>

      <div role="tablist" aria-label="Inbox sections" className="mb-3 flex flex-wrap gap-1.5">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => set("tab", t.id === "approvals" ? null : t.id)} data-testid={`inbox-tab-${t.id}`}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-ui-xs font-semibold transition ${tab === t.id ? "border-primary/50 bg-primary/12 text-foreground" : "border-border bg-card/50 text-muted-foreground hover:text-foreground"}`}>
            {t.icon}{t.label}
            <span className="rounded-full bg-muted px-1.5 font-mono text-ui-2xs" data-testid={`inbox-count-${t.id}`}>{t.count}</span>
            {!!t.alert && <span className="rounded-full bg-destructive/15 px-1.5 font-mono text-ui-2xs text-destructive" title="SLA breached">{t.alert} breached</span>}
          </button>
        ))}
        {tab === "mentions" && unread.length > 0 && (
          <Button size="sm" variant="ghost" icon={<CheckCheck size={13} />} className="ml-auto" onClick={() => void markRead(unread.map((m) => m.notification_id))} data-testid="mark-all-read">Mark all read</Button>
        )}
      </div>

      {inbox.error && !data ? <ErrorState error={inbox.error} title="Your inbox could not load" onRetry={inbox.reload} /> : !data ? (
        <div className="space-y-2" role="status" aria-label="Loading inbox">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)}</div>
      ) : (
        <div role="tabpanel" aria-label={tabs.find((t) => t.id === tab)?.label}>
          {tab === "approvals" && (approvals.length ? (
            <ul className="space-y-2" data-testid="approval-rows">
              {approvals.map((it) => (
                <InboxRow key={`${it.request.request_id}-${it.step?.stage ?? ""}`} item={it} onOpen={() => open(it.request.request_id)}
                  action={it.step?.status === "PENDING" ? (
                    <Button size="sm" variant="primary" icon={<Check size={12} />} onClick={() => { setQuick({ item: it, key: Date.now() }); setQuickOpen(true); }} data-testid="quick-approve">Approve</Button>
                  ) : it.step?.status === "INFO_REQUESTED" ? <span className="text-ui-2xs font-semibold text-warning">waiting for info</span> : null} />
              ))}
            </ul>
          ) : <QueueEmpty kind="approvals" who={who} />)}
          {tab === "info" && (info.length ? (
            <ul className="space-y-2" data-testid="info-rows">
              {info.map((it) => (
                <InboxRow key={`${it.request.request_id}-${it.step?.stage ?? ""}`} item={it} onOpen={() => open(it.request.request_id)}
                  action={<Button size="sm" icon={<Reply size={12} />} onClick={() => open(it.request.request_id)} data-testid="answer-button">Answer</Button>} />
              ))}
            </ul>
          ) : <QueueEmpty kind="info" who={who} />)}
          {tab === "mentions" && (mentions.length ? (
            <ul className="space-y-2" data-testid="mention-rows">
              {mentions.map((n) => <MentionRow key={n.notification_id} n={n} onOpen={() => { if (!n.read_at) void markRead([n.notification_id]); open(n.request_id); }} />)}
            </ul>
          ) : <QueueEmpty kind="mentions" who={who} />)}
        </div>
      )}

      <RequestDrawer requestId={openId} onClose={() => set("open", null)} onChanged={() => inbox.reload()} />
      {quick && (
        <ActionDialog key={quick.key} action={quickOpen ? "approve" : null} request={quick.item.request} step={quick.item.step}
          onClose={() => setQuickOpen(false)}
          onDone={(d, action) => { push({ tone: "success", title: `${d.request_id}: ${doneMessage(action, d, quick.item.step?.stage ?? null)}` }); inbox.reload(); }}
          onConflict={(w) => { inbox.reload(); push({ tone: "warning", title: w.title, message: w.message }); }}
          onStoreDown={(w) => push({ tone: "warning", title: w.title, message: w.message })} />
      )}
      <ToastViewport toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}

function InboxRow({ item, onOpen, action }: { item: InboxItem; onOpen: () => void; action?: ReactNode }) {
  const r = item.request;
  const s = item.step;
  const sla = s?.sla_state ?? r.sla_state;
  return (
    <li className={`glass flex flex-wrap items-center gap-3 rounded-xl px-3 py-2.5 ${sla === "breached" ? "border-destructive/50" : ""}`} data-testid="inbox-row" data-request-id={r.request_id} data-sla={sla}>
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left" aria-label={`Open ${r.request_id}: ${r.title}`}>
        {(s?.stage ?? r.current_stage) && <StageBadge stage={s?.stage ?? r.current_stage} />}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="font-mono text-ui-2xs font-semibold text-muted-foreground">{r.request_id}</span>
            <span className="truncate text-ui-sm font-semibold">{r.title}</span>
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-xs text-muted-foreground">
            <Lane from={r.source_location} to={r.dest_location} compact />
            <span>·</span><Money value={r.value_usd} />
            <span>· from {r.requester.display_name}</span>
            {item.reason && <span className="text-foreground/80">· {item.reason}</span>}
          </span>
        </span>
      </button>
      <span className="flex flex-wrap items-center gap-2">
        <RoutingWarningIcon warnings={s?.routing_warnings.length ? s.routing_warnings : r.routing_warnings} />
        {s && s.assigned_via !== "rule" && <AssignedViaBadge via={s.assigned_via} ruleId={s.rule_id} />}
        <SafeSla state={sla} dueAt={s?.sla_due_at ?? r.sla_due_at} />
        <SafePriority priority={r.priority} />
        {action}
      </span>
    </li>
  );
}

function MentionRow({ n, onOpen }: { n: Notification; onOpen: () => void }) {
  return (
    <li className={`glass rounded-xl ${n.read_at ? "" : "border-primary/40"}`} data-testid="mention-row" data-unread={n.read_at ? "false" : "true"}>
      <button type="button" onClick={onOpen} className="flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-accent/40">
        <Avatar person={n.actor} size={26} />
        <span className="min-w-0 flex-1">
          <span className="block text-ui-sm font-semibold leading-snug">{n.title}</span>
          {n.body && <span className="mt-0.5 line-clamp-2 block text-ui-xs text-muted-foreground">{n.body}</span>}
          <span className="mt-0.5 block text-ui-2xs text-muted-foreground">
            {n.request_id && <span className="font-mono">{n.request_id} · </span>}<span title={dateTime(n.created_at)}>{ago(n.created_at)}</span>
          </span>
        </span>
        {!n.read_at && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="unread" />}
      </button>
    </li>
  );
}

/** Empty queue that names the acting persona and suggests someone who does have work (from live data). */
function QueueEmpty({ kind, who }: { kind: TabId; who: string }) {
  const { me, people, setActAs, identityKey } = useAppState();
  const open = useApi<RequestSummary[]>(kind === "mentions" ? null : "/requests?status=IN_REVIEW&limit=200", [identityKey]);
  const suggestion = useMemo(() => {
    const rows = Array.isArray(open.data) ? open.data.map((r) => normalizeSummary(r)) : [];
    const tally = new Map<string, { email: string; name: string; n: number; stages: Map<Stage, number> }>();
    for (const r of rows) {
      const target = kind === "approvals" ? (r.sla_state !== "paused" ? r.current_assignee : null) : (r.sla_state === "paused" ? r.requester : null);
      if (!target?.email || target.email === me?.email) continue;
      const t = tally.get(target.email) ?? { email: target.email, name: target.display_name, n: 0, stages: new Map() };
      t.n += 1;
      if (r.current_stage) t.stages.set(r.current_stage, (t.stages.get(r.current_stage) ?? 0) + 1);
      tally.set(target.email, t);
    }
    const top = [...tally.values()].sort((a, b) => b.n - a.n)[0];
    if (!top) return null;
    const stage = [...top.stages.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const active = people.some((p) => p.email === top.email);
    return { ...top, stage, canSwitch: !!me?.demo_personas && active };
  }, [open.data, kind, me, people]);

  const title = kind === "approvals" ? `Nothing is waiting for ${who}` : kind === "info" ? `No questions waiting for ${who}` : `No mentions for ${who}`;
  const base = kind === "approvals" ? "No approval step is assigned to you right now." : kind === "info" ? "No approver has asked you for information." : "Mentions appear here when someone writes your @handle in a comment.";
  const hint = suggestion
    ? kind === "approvals"
      ? `Act as ${suggestion.name} to see a ${suggestion.stage ? STAGE_SHORT[suggestion.stage] : "review"} queue (${suggestion.n} waiting).`
      : `Act as ${suggestion.name} to answer an open question (${suggestion.n} waiting).`
    : null;
  return (
    <EmptyState title={title} icon={<UserRoundCheck size={24} />}
      message={<span data-testid="queue-empty-message">{base}{hint ? <> <span className="font-semibold text-foreground" data-testid="persona-suggestion">{hint}</span></> : null}</span>}
      action={suggestion?.canSwitch ? <Button size="sm" variant="primary" onClick={() => setActAs(suggestion.email)} data-testid="act-as-suggestion">Act as {suggestion.name}</Button> : undefined} />
  );
}
