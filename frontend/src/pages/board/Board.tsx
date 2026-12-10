// Transfer Board — sprint-style Kanban of every request (Draft → Finance → Trade → IBP → Ready for SAP → In SAP /
// transit → Received → Closed). Drag a card to the next column to approve / execute (the server decides who may),
// click it for the drawer (?open=XFER-… so it is shareable), and watch cards flash as live events arrive.
import { ChevronLeft, ChevronRight, KanbanSquare, MousePointerClick, Plus, Search, UserRound, X } from "lucide-react";
import { DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { COLUMN_COLOR, COLUMN_LABEL, Money } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { PageHeader } from "../../components/PageHeader";
import { Skeleton } from "../../components/Skeleton";
import { Button, Segmented } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { useLive, useLiveReload } from "../../context/Live";
import { ActionDialog, doneMessage } from "../../features/requests/ActionDialog";
import { useWaves } from "../../features/requests/hooks";
import { ACTION_LABEL, actingName } from "../../features/requests/labels";
import { NewRequestModal } from "../../features/requests/NewRequestModal";
import { activeStep, COLUMN_ORDER, normalizeBoard, normalizeDetail } from "../../features/requests/normalize";
import { RequestDrawer } from "../../features/requests/RequestDrawer";
import { ToastViewport, useToasts } from "../../features/requests/Toast";
import { useApi } from "../../hooks/useApi";
import { ApiError, apiGet, isEnvelope, withQuery } from "../../lib/api";
import { num } from "../../lib/format";
import type { Board as BoardData, BoardCard as Card, BoardColumn, ColumnId, RequestDetail, WorkflowAction } from "../../lib/types";
import { BoardCard } from "./BoardCard";
import { dropIntent, NEXT_COLUMN, notAllowedMessage } from "./dnd";

const SELECT = "h-8 rounded-lg border border-border bg-card/70 px-2 text-ui-xs font-medium text-foreground outline-none hover:border-foreground/30 focus:border-ring";
const COL_W = "w-[17.5rem]";

export default function Board() {
  const { identityKey, reference, me, people } = useAppState();
  const [sp, setSp] = useSearchParams();
  const wave = sp.get("wave") ?? "";
  const franchise = sp.get("franchise") ?? "";
  const region = sp.get("region") ?? "";
  const mine = sp.get("mine") === "1";
  const group = sp.get("group") === "franchise" ? "franchise" : "none";
  const q = sp.get("q") ?? "";
  const openId = sp.get("open");

  const setParam = useCallback((k: string, v: string | null, push = false) => {
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      if (v) n.set(k, v); else n.delete(k);
      return n;
    }, { replace: !push });
  }, [setSp]);

  // search box → debounced ?q=
  const [search, setSearch] = useState(q);
  useEffect(() => { setSearch(q); }, [q]);
  useEffect(() => {
    if (search.trim() === q) return;
    const t = setTimeout(() => setParam("q", search.trim() || null), 300);
    return () => clearTimeout(t);
  }, [search, q, setParam]);

  const path = withQuery("/board", { wave_id: wave, franchise, region, mine: mine ? "true" : undefined, q });
  const board = useApi<BoardData>(path, [identityKey]);
  const data = useMemo(() => (board.data ? normalizeBoard(board.data) : null), [board.data]);
  useLiveReload(board.reload);
  const waves = useWaves();
  const { toasts, push, dismiss } = useToasts();
  const readOnly = board.source === "synthetic" || !!me?.kiosk;

  // live flash: cards whose request appears in new events glow briefly
  const { subscribe } = useLive();
  const [flash, setFlash] = useState<Record<string, number>>({});
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const flashIds = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const stamp = Date.now() + Math.random();
    setFlash((f) => ({ ...f, ...Object.fromEntries(ids.map((id) => [id, stamp])) }));
    timers.current.push(setTimeout(() => setFlash((f) => {
      const n = { ...f };
      for (const id of ids) if (n[id] === stamp) delete n[id];
      return n;
    }), 2600));
  }, []);
  useEffect(() => subscribe((evs) => flashIds([...new Set(evs.map((e) => e.request_id).filter((x): x is string => !!x))])), [subscribe, flashIds]);
  useEffect(() => () => { timers.current.forEach(clearTimeout); }, []);

  // columns: Closed collapsed by default
  const [collapsed, setCollapsed] = useState<Set<ColumnId>>(() => new Set<ColumnId>(["CLOSED"]));
  const toggle = (id: ColumnId) => setCollapsed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // drag and drop
  const dragRef = useRef<Card | null>(null);
  const [dragging, setDragging] = useState<Card | null>(null);
  const [over, setOver] = useState<ColumnId | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ action: WorkflowAction; detail: RequestDetail; key: number } | null>(null);
  const [dropOpen, setDropOpen] = useState(false);

  const onDragStart = (card: Card) => (e: DragEvent<HTMLDivElement>) => {
    dragRef.current = card;
    setDragging(card);
    try {
      e.dataTransfer?.setData("text/plain", card.request_id);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    } catch { /* some environments have no DataTransfer */ }
  };
  const endDrag = () => { dragRef.current = null; setDragging(null); setOver(null); };

  const handleDrop = async (card: Card, target: ColumnId) => {
    const intent = dropIntent(card, target);
    if (intent.kind === "noop") return;
    if (intent.kind === "reject") { push({ tone: "warning", title: "Can't move it there", message: intent.hint }); return; }
    if (readOnly) { push({ tone: "warning", title: "Read-only right now", message: me?.kiosk ? "This deployment runs in kiosk mode — changes are disabled." : "The workflow store is unavailable, so the board shows a labelled synthetic copy. Changes are disabled until it is back." }); return; }
    setChecking(card.request_id);
    try {
      const body = await apiGet<unknown>(`/requests/${encodeURIComponent(card.request_id)}`);
      const d = normalizeDetail(isEnvelope(body) ? body.data : body);
      if (d.column !== card.column) {
        push({ tone: "info", title: `${card.request_id} has moved on`, message: `It is now in ${COLUMN_LABEL[d.column]} — the board has been refreshed.` });
        board.reload();
        return;
      }
      if (!d.allowed_actions.includes(intent.action)) {
        push({ tone: "warning", title: `You can't ${ACTION_LABEL[intent.action].toLowerCase()} this as ${actingName(me)}`, message: notAllowedMessage(intent.action, d, people) });
        return;
      }
      setDrop({ action: intent.action, detail: d, key: Date.now() });
      setDropOpen(true);
    } catch (e) {
      push({ tone: "danger", title: `Couldn't check ${card.request_id}`, message: e instanceof ApiError ? e.detail || e.message : "The request could not be loaded." });
    } finally {
      setChecking(null);
    }
  };

  const cellHandlers = (col: ColumnId) => ({
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      if (over !== col) setOver(col);
    },
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      const next = e.relatedTarget as Node | null;
      if (next && e.currentTarget.contains(next)) return;
      setOver((o) => (o === col ? null : o));
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const card = dragRef.current;
      endDrag();
      if (card) void handleDrop(card, col);
    },
  });

  const [newOpen, setNewOpen] = useState(false);

  const columns: BoardColumn[] = data?.columns ?? COLUMN_ORDER.map((id) => ({ id, label: COLUMN_LABEL[id], stage: null, cards: [], count: 0, value_usd: 0 }));
  const allCards = columns.flatMap((c) => c.cards);
  const lanes: (string | null)[] = group === "franchise" ? [...new Set(allCards.map((c) => c.franchise || "Unassigned"))].sort() : [null];
  const filtersOn = !!(wave || franchise || region || mine || q);
  const totals = data?.totals ?? { count: 0, value_usd: 0 };
  const activeWave = waves.list.find((w) => w.status === "ACTIVE");

  const validTarget = (col: ColumnId) => !!dragging && NEXT_COLUMN[dragging.column] === col && dragging.column !== "DONE" && dragging.column !== "CLOSED";

  return (
    <div data-testid="board-page">
      <PageHeader
        title="Transfer Board"
        icon={<KanbanSquare size={18} />}
        why="Every excess-inventory transfer from draft to goods receipt. Drag a card to the next column to approve or execute it — the server checks who may — and routing problems, open questions and SLA risk show on the card."
        meta={board}
        actions={<Button variant="cta" icon={<Plus size={14} />} onClick={() => setNewOpen(true)} data-testid="new-request-button">New request</Button>}
      />

      <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="board-toolbar">
        <select name="wave" aria-label="Transfer wave" className={SELECT} value={wave} onChange={(e) => setParam("wave", e.target.value || null)} data-testid="filter-wave">
          <option value="">All waves</option>
          {waves.list.map((w) => <option key={w.wave_id} value={w.wave_id}>{w.name}{w.status === "ACTIVE" ? " (active)" : w.status === "CLOSED" ? " (closed)" : ""}</option>)}
        </select>
        <select name="franchise" aria-label="Franchise" className={SELECT} value={franchise} onChange={(e) => setParam("franchise", e.target.value || null)} data-testid="filter-franchise">
          <option value="">All franchises</option>
          {(reference?.franchises ?? []).map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <select name="region" aria-label="Region" className={SELECT} value={region} onChange={(e) => setParam("region", e.target.value || null)} data-testid="filter-region">
          <option value="">All regions</option>
          {(reference?.regions ?? []).map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <button type="button" aria-pressed={mine} onClick={() => setParam("mine", mine ? null : "1")} data-testid="filter-mine"
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-ui-xs font-semibold transition ${mine ? "border-primary/50 bg-primary/12 text-primary" : "border-border bg-card/70 text-muted-foreground hover:text-foreground"}`}
          title={`Requests where ${actingName(me)} is the requester or current approver`}>
          <UserRound size={13} /> Only mine
        </button>
        <label className="relative flex items-center">
          <Search size={13} className="pointer-events-none absolute left-2.5 text-muted-foreground" />
          <input type="search" name="q" aria-label="Search requests" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search id, SKU, product, site…"
            className={`${SELECT} w-56 pl-7`} data-testid="filter-search" />
        </label>
        <span className="flex items-center gap-1.5 text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">
          Group by
          <Segmented size="sm" label="Group by" value={group} onChange={(v) => setParam("group", v === "none" ? null : v)}
            options={[{ value: "none", label: "None" }, { value: "franchise", label: "Franchise" }]} />
        </span>
        {filtersOn && (
          <button type="button" onClick={() => setSp(new URLSearchParams(openId ? { open: openId } : {}), { replace: true })} className="inline-flex items-center gap-1 text-ui-xs font-semibold text-primary hover:underline" data-testid="clear-filters">
            <X size={12} /> Clear filters
          </button>
        )}
        <span className="ml-auto text-ui-xs text-muted-foreground" data-testid="board-totals">
          <span className="num font-semibold text-foreground">{num(totals.count)}</span> requests · <Money value={totals.value_usd} className="font-semibold text-foreground" />
          {activeWave && !wave && <> · active wave <span className="font-semibold text-foreground">{activeWave.name}</span></>}
        </span>
      </div>
      <p className="mb-2 flex items-center gap-1.5 text-ui-2xs text-muted-foreground">
        <MousePointerClick size={12} /> Drag a card onto the next column to approve, send to SAP or post goods movements; click it for the conversation, routing and history.
      </p>

      {board.error && !data ? (
        <ErrorState error={board.error} title="The board could not load" onRetry={board.reload} />
      ) : (
        <>
          {data && totals.count === 0 && (
            <div className="mb-3">
              <EmptyState compact title={filtersOn ? "No requests match these filters" : "No transfer requests yet"}
                message={filtersOn ? "Try another wave or franchise, or clear the filters." : "Start one from the Excess Inventory page or with New request."}
                action={filtersOn
                  ? <Button size="sm" onClick={() => setSp(new URLSearchParams(), { replace: true })}>Clear filters</Button>
                  : <Button size="sm" variant="primary" icon={<Plus size={12} />} onClick={() => setNewOpen(true)}>New request</Button>} />
            </div>
          )}
          <div className="overflow-auto rounded-xl border border-border/60 bg-card/20" style={{ maxHeight: "calc(100vh - 17rem)", minHeight: "22rem" }}
            role="region" aria-label="Transfer board columns" tabIndex={0} data-testid="board-scroller">
            <div className="w-max min-w-full px-2.5 pb-3">
              {/* sticky column headers */}
              <div className="sticky top-0 z-[3] -mx-2.5 mb-2 flex items-stretch gap-2.5 bg-background/90 px-2.5 pb-2 pt-2.5 backdrop-blur" data-testid="board-header">
                {columns.map((c) => <ColumnHeader key={c.id} col={c} collapsed={collapsed.has(c.id)} onToggle={() => toggle(c.id)} />)}
              </div>
              {!data && board.loading ? (
                <div className="flex gap-2.5" role="status" aria-label="Loading board">
                  {COLUMN_ORDER.map((id) => (
                    <div key={id} className={`${id === "CLOSED" ? "w-11" : COL_W} space-y-2`}>
                      {id !== "CLOSED" && [0, 1, 2].map((i) => <Skeleton key={i} className="h-28 w-full rounded-lg" />)}
                    </div>
                  ))}
                </div>
              ) : lanes.map((lane) => {
                const laneCards = (col: BoardColumn) => (lane === null ? col.cards : col.cards.filter((k) => (k.franchise || "Unassigned") === lane));
                const laneTotal = lane === null ? null : allCards.filter((k) => (k.franchise || "Unassigned") === lane);
                return (
                  <div key={lane ?? "all"} className={lane !== null ? "mb-3" : ""} data-testid="board-lane" data-lane={lane ?? "all"}>
                    {lane !== null && laneTotal && (
                      <div className="sticky left-0 z-[1] mb-1.5 inline-flex items-center gap-2 rounded-md px-1 text-ui-xs font-bold">
                        {lane}
                        <span className="font-mono font-normal text-muted-foreground">{laneTotal.length}</span>
                        <Money value={laneTotal.reduce((s, k) => s + k.value_usd, 0)} className="font-normal text-muted-foreground" />
                      </div>
                    )}
                    <div className="flex gap-2.5">
                      {columns.map((c) => {
                        const isCollapsed = collapsed.has(c.id);
                        const cards = laneCards(c);
                        const isOver = over === c.id;
                        const valid = validTarget(c.id);
                        const ring = dragging && dragging.column !== c.id
                          ? isOver ? (valid ? "ring-2 ring-success/60 bg-success/8" : "ring-2 ring-destructive/45 bg-destructive/5") : valid ? "outline-dashed outline-1 outline-success/45" : ""
                          : "";
                        return (
                          <div key={c.id} {...cellHandlers(c.id)} data-testid="board-column" data-column={c.id} aria-label={`${COLUMN_LABEL[c.id]} column`}
                            className={`${isCollapsed ? "w-11" : COL_W} shrink-0 rounded-lg p-1 transition ${lane === null ? "min-h-[16rem]" : "min-h-[6rem]"} ${ring}`}>
                            {isCollapsed ? (
                              <button type="button" onClick={() => toggle(c.id)} className="flex h-full min-h-[6rem] w-full flex-col items-center gap-1 rounded-md py-2 text-muted-foreground hover:bg-accent"
                                aria-label={`Expand ${COLUMN_LABEL[c.id]} (${cards.length})`}>
                                <span className="text-ui-2xs font-bold uppercase tracking-wide [writing-mode:vertical-rl]">{COLUMN_LABEL[c.id]}</span>
                                <span className="font-mono text-ui-2xs">{cards.length}</span>
                              </button>
                            ) : (
                              <div className="space-y-2">
                                {cards.map((k) => (
                                  <BoardCard key={k.request_id} card={k} waves={waves.list} flashKey={flash[k.request_id]} checking={checking === k.request_id}
                                    dimmed={!!dragging && dragging.request_id === k.request_id}
                                    onOpen={() => setParam("open", k.request_id, true)} onDragStart={onDragStart(k)} onDragEnd={endDrag} />
                                ))}
                                {cards.length === 0 && (
                                  <div className="rounded-lg border border-dashed border-border/70 px-2 py-4 text-center text-ui-2xs text-muted-foreground">
                                    {isOver && dragging ? dropLabel(dragging, c.id) : "No cards"}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      <RequestDrawer requestId={openId} onClose={() => setParam("open", null)} onChanged={() => board.reload()} />
      <NewRequestModal open={newOpen} onClose={() => setNewOpen(false)}
        onCreated={(d) => {
          board.reload();
          push({ tone: "success", title: `${d.request_id} created`, message: d.status === "DRAFT" ? "Saved as a draft." : `Submitted — with ${d.current_assignee?.display_name ?? "Finance"} for Finance.` });
          setParam("open", d.request_id, true);
        }} />
      {drop && (
        <ActionDialog key={drop.key} action={dropOpen ? drop.action : null} request={drop.detail} detail={drop.detail} step={activeStep(drop.detail.steps)}
          onClose={() => setDropOpen(false)}
          onDone={(d, action) => {
            push({ tone: "success", title: `${d.request_id}: ${doneMessage(action, d, drop.detail.current_stage)}` });
            board.reload();
            flashIds([d.request_id]);
          }}
          onConflict={(w) => { board.reload(); push({ tone: "warning", title: w.title, message: w.message }); }}
          onStoreDown={(w) => push({ tone: "warning", title: w.title, message: w.message })} />
      )}
      <ToastViewport toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}

function dropLabel(card: Card, col: ColumnId): string {
  const i = dropIntent(card, col);
  return i.kind === "action" ? `Drop to ${ACTION_LABEL[i.action].toLowerCase()}` : "Not the next step";
}

function ColumnHeader({ col, collapsed, onToggle }: { col: BoardColumn; collapsed: boolean; onToggle: () => void }) {
  const color = COLUMN_COLOR[col.id];
  const label = col.label || COLUMN_LABEL[col.id];
  if (collapsed) {
    return (
      <button type="button" onClick={onToggle} aria-expanded={false} aria-label={`Expand ${label} column (${col.count})`} data-testid="column-header" data-column={col.id}
        className="flex w-11 shrink-0 flex-col items-center justify-center gap-1 rounded-lg border border-border/70 bg-card/60 py-1.5 hover:bg-accent">
        <span className="flex items-center gap-0.5"><span className="h-2 w-2 rounded-full" style={{ background: color }} /><ChevronRight size={11} className="text-muted-foreground" /></span>
        <span className="font-mono text-ui-2xs text-muted-foreground">{col.count}</span>
      </button>
    );
  }
  return (
    <div className={`${COL_W} shrink-0 rounded-lg border border-border/70 bg-card/60 px-2.5 py-2`} data-testid="column-header" data-column={col.id}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 10px ${color}` }} aria-hidden="true" />
          <span className="truncate text-ui-sm font-bold">{label}</span>
          <span className="rounded-full bg-muted px-1.5 font-mono text-ui-2xs text-muted-foreground" data-testid="column-count">{col.count}</span>
        </span>
        <span className="flex items-center gap-1">
          <Money value={col.value_usd} className="text-ui-xs text-muted-foreground" />
          <button type="button" onClick={onToggle} aria-expanded aria-label={`Collapse ${label} column`} className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground">
            <ChevronLeft size={13} />
          </button>
        </span>
      </div>
    </div>
  );
}
