import { Bell, CheckCheck, Menu, Moon, Radio, Sun, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Avatar } from "../components/domain";
import { useAppState } from "../context/AppState";
import { useLive, useLiveReload } from "../context/Live";
import { useApi } from "../hooks/useApi";
import { apiPost } from "../lib/api";
import { ago } from "../lib/format";
import type { Notification, PersonFunction } from "../lib/types";
import { LogoMark } from "./Logo";

const SELECT = "h-8 max-w-[15rem] rounded-lg border border-border bg-card/70 px-2 text-ui-xs font-medium text-foreground outline-none hover:border-foreground/30 focus:border-ring";
const FUNCTION_LABEL: Record<PersonFunction, string> = { DEMAND: "Demand planning", COE: "Demand CoE", FINANCE: "Finance", TRADE: "Trade compliance", IBP: "IBP" };
const FUNCTION_ORDER: PersonFunction[] = ["DEMAND", "COE", "FINANCE", "TRADE", "IBP"];

/** "Live" pill: green while the event feed answers, grey when it does not. */
function LivePill() {
  const { connected, lastOkAt } = useLive();
  return (
    <span data-testid="live-pill" data-connected={connected ? "true" : "false"}
      title={connected && lastOkAt ? `Live updates every 4 s — last ${ago(new Date(lastOkAt))}` : "Live updates paused — the app keeps retrying"}
      className={`hidden items-center gap-1.5 rounded-full border px-2 py-0.5 text-ui-2xs font-bold sm:inline-flex ${connected ? "border-success/40 bg-success/10 text-success" : "border-border text-muted-foreground"}`}>
      <span className="relative inline-flex h-2 w-2">
        {connected && <span className="absolute inset-0 animate-[pulse-ring_1.6s_ease-out_infinite] rounded-full bg-success" />}
        <span className={`relative h-2 w-2 rounded-full ${connected ? "bg-success" : "bg-muted-foreground"}`} />
      </span>
      <Radio size={11} className="hidden" /> Live
    </span>
  );
}

/** Bell with unread count and a dropdown of the acting identity's notifications. */
function NotificationsBell() {
  const { identityKey, me } = useAppState();
  const n = useApi<{ items: Notification[]; unread: number }>("/notifications", [identityKey]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const email = me?.email;
  useLiveReload(n.reload, (e) => !!email && (e.actor.email !== email));
  useEffect(() => {
    if (!open) return;
    const onDoc = (ev: MouseEvent) => { if (box.current && !box.current.contains(ev.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  const unread = n.data?.unread ?? 0;
  const items = n.data?.items ?? [];
  const markAll = async () => {
    try { await apiPost("/notifications/read", { all: true }); } finally { n.reload(); }
  };
  return (
    <div className="relative" ref={box}>
      <button type="button" onClick={() => setOpen((o) => !o)} data-testid="notifications-bell"
        className="relative grid h-8 w-8 place-items-center rounded-lg border border-border hover:bg-accent" aria-label={`Notifications${unread ? ` (${unread} unread)` : ""}`}>
        <Bell size={15} />
        {unread > 0 && (
          <span className="absolute -right-1.5 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-db-lava px-1 text-[10px] font-bold text-white" data-testid="notifications-unread">{unread > 99 ? "99+" : unread}</span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-10 z-50 w-[min(92vw,380px)] overflow-hidden rounded-xl border border-border bg-popover shadow-2xl" role="dialog" aria-label="Notifications">
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <span className="text-ui-sm font-bold">Notifications</span>
            <button type="button" onClick={markAll} className="inline-flex items-center gap-1 text-ui-2xs font-semibold text-primary hover:underline" disabled={!unread}>
              <CheckCheck size={12} /> Mark all read
            </button>
          </div>
          <ul className="max-h-[60vh] overflow-y-auto">
            {items.length === 0 && <li className="px-3 py-6 text-center text-ui-xs text-muted-foreground">Nothing new for {me?.display_name ?? "you"}.</li>}
            {items.slice(0, 25).map((it) => (
              <li key={it.notification_id} className={`border-b border-border/60 last:border-0 ${it.read_at ? "" : "bg-primary/5"}`}>
                <Link to={it.request_id ? `/requests/${it.request_id}` : "/inbox"} onClick={() => setOpen(false)} className="flex gap-2.5 px-3 py-2.5 hover:bg-accent">
                  <Avatar person={it.actor} size={24} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-ui-xs font-semibold leading-snug">{it.title}</span>
                    {it.body && <span className="line-clamp-2 block text-ui-2xs text-muted-foreground">{it.body}</span>}
                    <span className="mt-0.5 block text-ui-2xs text-muted-foreground">{it.request_id ? <span className="font-mono">{it.request_id}</span> : null} · {ago(it.created_at)}</span>
                  </span>
                  {!it.read_at && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="unread" />}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Fixed top bar: brand, enterprise chip, live pill, "act as" persona, notifications, theme, signed-in user. */
export function Navbar({ onMenu }: { onMenu: () => void }) {
  const { theme, toggleTheme, me, actAs, setActAs, people, reference } = useAppState();
  const realInitials = me?.real_email ? me.real_email.split("@")[0].split(/[._-]/).filter(Boolean).slice(0, 2).map((s) => s[0]!.toUpperCase()).join("") : "";
  const grouped = FUNCTION_ORDER.map((f) => ({ f, list: people.filter((p) => p.function === f) })).filter((g) => g.list.length);
  return (
    <header className="fixed inset-x-0 top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-background/85 px-3 backdrop-blur-md md:px-4" data-testid="navbar">
      <button type="button" onClick={onMenu} className="rounded-md p-1.5 hover:bg-accent md:hidden" aria-label="Open navigation"><Menu size={18} /></button>
      <Link to="/how-it-works" className="flex min-w-0 items-center gap-2.5" aria-label="Excess Inventory Transfer — How It Works">
        <LogoMark />
        <span className="hidden truncate text-ui-md font-extrabold tracking-tight sm:inline">Excess Inventory Transfer</span>
      </Link>
      <span className="hidden whitespace-nowrap rounded-full border border-warning/40 bg-warning/10 px-2.5 py-0.5 text-ui-2xs font-bold text-warning lg:inline"
        title="Customer-neutral synthetic enterprise — no real company, site, product or person names.">
        {reference?.company ?? "Halcyon MedTech (synthetic)"}
      </span>
      <LivePill />

      <div className="ml-auto flex items-center gap-2">
        {me?.demo_personas && (
          <label className="hidden items-center gap-1.5 md:flex">
            <span className="text-ui-2xs font-semibold uppercase tracking-wide text-muted-foreground">Act as</span>
            <select name="act-as" aria-label="Act as persona" className={SELECT} value={actAs ?? ""} onChange={(e) => setActAs(e.target.value || null)} data-testid="persona-switcher">
              <option value="">Myself ({me.real_email.split("@")[0]})</option>
              {grouped.map((g) => (
                <optgroup key={g.f} label={FUNCTION_LABEL[g.f]}>
                  {g.list.map((p) => <option key={p.email} value={p.email}>{p.display_name} — {p.title}{p.out_of_office ? " (out of office)" : ""}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
        )}
        <NotificationsBell />
        <button type="button" onClick={toggleTheme} className="grid h-8 w-8 place-items-center rounded-lg border border-border hover:bg-accent"
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} data-testid="theme-toggle">
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>
        {me ? (
          <span className="flex items-center gap-2 rounded-full border border-border bg-card/70 py-0.5 pl-0.5 pr-2.5" data-testid="user-chip"
            title={`Signed in as ${me.real_email}${me.roles.length ? ` · ${me.roles.join(", ")}` : ""}${me.acting_as ? ` — acting as ${me.acting_as.display_name}` : ""}`}>
            {me.acting_as ? <Avatar person={me.acting_as} size={28} /> : (
              <span className="grid h-7 w-7 place-items-center rounded-full bg-primary/20 text-ui-2xs font-bold text-primary">{realInitials || <UserRound size={14} />}</span>
            )}
            <span className="hidden max-w-[180px] truncate text-ui-xs font-medium xl:inline">{me.acting_as ? me.acting_as.display_name : me.real_email}</span>
            {me.is_admin && <span className="rounded bg-primary/15 px-1.5 text-ui-2xs font-bold text-primary">admin</span>}
            {!me.is_admin && me.is_coordinator && <span className="rounded bg-info/15 px-1.5 text-ui-2xs font-bold text-info">coordinator</span>}
          </span>
        ) : (
          <span className="grid h-8 w-8 place-items-center rounded-full border border-border text-muted-foreground" title="Signed-in user unavailable"><UserRound size={15} /></span>
        )}
      </div>
    </header>
  );
}
