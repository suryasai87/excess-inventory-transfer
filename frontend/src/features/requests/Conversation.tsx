// Threaded, stage-tagged conversation on a request: questions, answers, decisions and system notes; inline replies,
// edit-own, resolve / reopen, and a composer with @mention autocomplete. Replaces "email the approver and wait".
import { CornerDownRight, MessageSquare, Pencil, RotateCcw, Send, CircleCheck } from "lucide-react";
import { ReactNode, useMemo, useRef, useState } from "react";
import { Avatar, StageBadge, STAGE_SHORT, STAGES } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { Button, Segmented } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { apiPatch, apiSend, newIdempotencyKey } from "../../lib/api";
import { ago, dateTime } from "../../lib/format";
import type { Comment, Person, RequestDetail, Stage, Thread } from "../../lib/types";
import { KindBadge } from "./Badges";
import { describeWriteError, WriteError } from "./errors";
import { actingName } from "./labels";
import { MentionText, MentionTextarea } from "./MentionTextarea";

function ErrorLine({ err }: { err: WriteError | null }) {
  if (!err) return null;
  return (
    <p role="alert" data-testid="comment-error" className="mt-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-ui-2xs">
      <span className="font-semibold">{err.title}</span>{err.message ? <span className="text-muted-foreground"> — {err.message}</span> : null}
    </p>
  );
}

/** One idempotency key per composed message, reused while the same text is retried. */
function useMessageKey() {
  const k = useRef<{ key: string; text: string } | null>(null);
  return {
    keyFor(text: string) {
      if (!k.current || k.current.text !== text) k.current = { key: newIdempotencyKey(), text };
      return k.current.key;
    },
    reset() { k.current = null; },
  };
}

export function Conversation({ detail, onChanged }: { detail: RequestDetail; onChanged: () => void }) {
  const [filter, setFilter] = useState<"all" | "open">("all");
  const threads = useMemo(() => [...detail.threads].sort((a, b) => String(a.root.created_at).localeCompare(String(b.root.created_at))), [detail.threads]);
  const openCount = threads.filter((t) => t.root.kind === "QUESTION" && !t.root.resolved).length;
  const shown = filter === "open" ? threads.filter((t) => t.root.kind === "QUESTION" && !t.root.resolved) : threads;
  return (
    <div className="space-y-3" data-testid="conversation">
      {threads.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-ui-xs text-muted-foreground">{threads.length} thread{threads.length === 1 ? "" : "s"}{openCount ? ` · ${openCount} open question${openCount === 1 ? "" : "s"}` : ""}</span>
          <Segmented size="sm" label="Filter threads" value={filter} onChange={setFilter}
            options={[{ value: "all", label: "All" }, { value: "open", label: `Open questions${openCount ? ` (${openCount})` : ""}` }]} />
        </div>
      )}
      {threads.length === 0 && (
        <EmptyState compact icon={<MessageSquare size={18} />} title="No conversation yet"
          message="Ask for context right here instead of email — tag a stage, @mention the requester or another approver, and they are notified." />
      )}
      {threads.length > 0 && shown.length === 0 && <EmptyState compact title="No open questions" message="Every question on this request has been answered." />}
      <ul className="space-y-2.5">
        {shown.map((t) => <ThreadView key={t.root.comment_id} requestId={detail.request_id} thread={t} onChanged={onChanged} />)}
      </ul>
      <Composer requestId={detail.request_id} defaultStage={detail.current_stage} onPosted={onChanged} />
    </div>
  );
}

function ThreadView({ requestId, thread, onChanged }: { requestId: string; thread: Thread; onChanged: () => void }) {
  const { people, me } = useAppState();
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<WriteError | null>(null);
  const msgKey = useMessageKey();
  const root = thread.root;
  const open = root.kind === "QUESTION" && !root.resolved;

  const sendReply = async () => {
    const text = reply.trim();
    if (!text || busy) return;
    setBusy(true); setErr(null);
    try {
      await apiSend("POST", `/requests/${encodeURIComponent(requestId)}/comments`, { body: text, parent_id: root.comment_id }, { headers: { "Idempotency-Key": msgKey.keyFor(text) } });
      msgKey.reset();
      setReply(""); setReplying(false);
      onChanged();
    } catch (e) { setErr(describeWriteError(e, actingName(me))); } finally { setBusy(false); }
  };

  const toggleResolved = async () => {
    setBusy(true); setErr(null);
    try { await apiPatch(`/comments/${root.comment_id}`, { resolved: !root.resolved }); onChanged(); }
    catch (e) { setErr(describeWriteError(e, actingName(me))); } finally { setBusy(false); }
  };

  return (
    <li data-testid="thread" data-kind={root.kind} data-resolved={root.resolved ? "true" : "false"}
      className={`rounded-xl border p-3 ${open ? "border-warning/45 bg-warning/5" : root.kind === "SYSTEM" ? "border-border/60 bg-muted/30" : "border-border/80 bg-background/40"}`}>
      <CommentView c={root} people={people} isRoot resolved={root.resolved} onChanged={onChanged}
        footer={root.kind !== "SYSTEM" && (
          <>
            <button type="button" onClick={() => setReplying((r) => !r)} className="inline-flex items-center gap-1 hover:text-foreground" data-testid="reply-button">
              <CornerDownRight size={12} /> Reply
            </button>
            {root.kind !== "DECISION" && (
              <button type="button" onClick={toggleResolved} disabled={busy} className="inline-flex items-center gap-1 hover:text-foreground" data-testid="resolve-button">
                {root.resolved ? <><RotateCcw size={12} /> Reopen</> : <><CircleCheck size={12} /> Resolve</>}
              </button>
            )}
          </>
        )} />
      {thread.replies.length > 0 && (
        <ul className="mt-2 space-y-2 border-l-2 border-border/80 pl-3">
          {thread.replies.map((r) => <li key={r.comment_id}><CommentView c={r} people={people} onChanged={onChanged} /></li>)}
        </ul>
      )}
      {replying && (
        <div className="mt-2 space-y-1.5 border-l-2 border-primary/40 pl-3">
          <MentionTextarea value={reply} onChange={setReply} people={people} label={`Reply to ${root.author.display_name}`} rows={2} autoFocus onSubmit={() => void sendReply()} testId="reply-textarea" placeholder="Reply… (@ to mention, ⌘/Ctrl + Enter to send)" />
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => { setReplying(false); setReply(""); }}>Cancel</Button>
            <Button size="sm" variant="primary" icon={<Send size={12} />} disabled={!reply.trim() || busy} onClick={() => void sendReply()} data-testid="reply-send">Reply</Button>
          </div>
        </div>
      )}
      <ErrorLine err={err} />
    </li>
  );
}

function CommentView({ c, people, isRoot = false, resolved = false, footer, onChanged }: {
  c: Comment; people: Person[]; isRoot?: boolean; resolved?: boolean; footer?: ReactNode; onChanged: () => void;
}) {
  const { me } = useAppState();
  const mine = !!me?.email && c.author.email === me.email && c.kind !== "SYSTEM";
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.body);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<WriteError | null>(null);

  const save = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true); setErr(null);
    try { await apiPatch(`/comments/${c.comment_id}`, { body: t }); setEditing(false); onChanged(); }
    catch (e) { setErr(describeWriteError(e, actingName(me))); } finally { setBusy(false); }
  };

  return (
    <div data-testid="comment" data-comment-id={c.comment_id}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <Avatar person={c.author} size={isRoot ? 24 : 20} />
        <span className="text-ui-xs font-semibold">{c.author.display_name}</span>
        <KindBadge kind={c.kind} />
        {c.stage && <StageBadge stage={c.stage} />}
        {isRoot && resolved && <span className="inline-flex items-center gap-1 text-ui-2xs font-semibold text-success" data-testid="resolved-chip"><CircleCheck size={11} /> resolved</span>}
        <span className="text-ui-2xs text-muted-foreground" title={dateTime(c.created_at)}>{ago(c.created_at)}{c.edited_at ? " · edited" : ""}</span>
      </div>
      {editing ? (
        <div className="mt-1.5 space-y-1.5">
          <MentionTextarea value={text} onChange={setText} people={people} label="Edit comment" rows={3} autoFocus onSubmit={() => void save()} testId="edit-textarea" />
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setText(c.body); }}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={!text.trim() || busy} onClick={() => void save()} data-testid="edit-save">Save</Button>
          </div>
        </div>
      ) : (
        <div className={`mt-1 text-ui-sm leading-relaxed ${c.kind === "SYSTEM" ? "text-muted-foreground" : ""}`}><MentionText body={c.body} people={people} /></div>
      )}
      {(footer || (mine && !editing)) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-3 text-ui-2xs font-semibold text-muted-foreground">
          {footer}
          {mine && !editing && (
            <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1 hover:text-foreground" data-testid="edit-button">
              <Pencil size={11} /> Edit
            </button>
          )}
        </div>
      )}
      <ErrorLine err={err} />
    </div>
  );
}

function Composer({ requestId, defaultStage, onPosted }: { requestId: string; defaultStage: Stage | null; onPosted: () => void }) {
  const { people, me } = useAppState();
  const [text, setText] = useState("");
  const [kind, setKind] = useState<"COMMENT" | "QUESTION">("COMMENT");
  const [stage, setStage] = useState<Stage | "">(defaultStage ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<WriteError | null>(null);
  const msgKey = useMessageKey();

  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true); setErr(null);
    const payload: Record<string, unknown> = { body, kind };
    if (stage) payload.stage = stage;
    try {
      await apiSend("POST", `/requests/${encodeURIComponent(requestId)}/comments`, payload, { headers: { "Idempotency-Key": msgKey.keyFor(`${kind}|${stage}|${body}`) } });
      msgKey.reset();
      setText(""); setKind("COMMENT");
      onPosted();
    } catch (e) { setErr(describeWriteError(e, actingName(me))); } finally { setBusy(false); }
  };

  return (
    <div className="rounded-xl border border-border bg-card/50 p-3" data-testid="composer">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-ui-xs font-semibold">
          <Avatar person={me?.acting_as ?? me?.person ?? (me ? { email: me.email, display_name: me.display_name ?? me.email } : null)} size={20} />
          {me ? `Comment as ${actingName(me)}` : "Comment"}
        </span>
        <span className="flex items-center gap-2">
          <Segmented size="sm" label="Comment kind" value={kind} onChange={setKind}
            options={[{ value: "COMMENT", label: "Comment" }, { value: "QUESTION", label: "Question", title: "Questions stay open until someone resolves them" }]} />
          <select name="comment-stage" aria-label="Stage tag" value={stage} onChange={(e) => setStage(e.target.value as Stage | "")} data-testid="composer-stage"
            className="h-7 rounded-md border border-input bg-background/60 px-1.5 text-ui-2xs font-semibold outline-none focus:border-ring">
            <option value="">No stage tag</option>
            {STAGES.map((s) => <option key={s} value={s}>{STAGE_SHORT[s]}</option>)}
          </select>
        </span>
      </div>
      <MentionTextarea value={text} onChange={setText} people={people} label="Write a comment" rows={3} onSubmit={() => void send()} testId="composer-textarea"
        placeholder={kind === "QUESTION" ? "Ask a question — @mention who should answer…" : "Add context — type @ to mention someone (⌘/Ctrl + Enter to send)…"} />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-ui-2xs text-muted-foreground">Mentioned people are notified; the requester and current approver always are.</span>
        <Button size="sm" variant="primary" icon={<Send size={12} />} disabled={!text.trim() || busy} onClick={() => void send()} data-testid="composer-send">
          {busy ? "Sending…" : kind === "QUESTION" ? "Ask" : "Comment"}
        </Button>
      </div>
      <ErrorLine err={err} />
    </div>
  );
}
