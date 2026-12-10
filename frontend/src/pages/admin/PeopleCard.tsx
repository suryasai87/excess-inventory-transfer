// People directory (GET /people?include_inactive=true): who approves what, who is away and who covers. Self edits own
// out-of-office + delegate; admins / coordinators edit anyone, toggle active and add people (e.g. a real workspace
// user to point rules at). Every change carries a reason; the routing engine reads the result on the next request.
import { PlaneTakeoff, Plus, Search, UserCheck, Users, UserX } from "lucide-react";
import { useMemo, useState } from "react";
import { Card } from "../../components/Card";
import { PersonChip } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { SkeletonCard } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { Button, FilterChip } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import type { ApiState } from "../../hooks/useApi";
import { apiPatch, apiPost } from "../../lib/api";
import { date } from "../../lib/format";
import type { Person, PersonFunction } from "../../lib/types";
import { Dialog, Field, FormError, INPUT, ReadOnlyNote, ReasonField, localPart, readOnlyReason, useGovernAccess } from "../routing/govern-ui";
import { isEmail, WorkspaceUserPicker } from "./WorkspaceUserPicker";

export const FUNCTIONS: { id: PersonFunction; label: string }[] = [
  { id: "DEMAND", label: "Demand planners" }, { id: "COE", label: "Demand CoE" }, { id: "FINANCE", label: "Finance" },
  { id: "TRADE", label: "Trade compliance" }, { id: "IBP", label: "IBP" },
];

const ref = (p: Person) => ({ email: p.email, display_name: p.display_name, title: p.title, avatar_hue: p.avatar_hue });
const today = () => new Date().toISOString().slice(0, 10);
const awayNow = (p: Person) => p.out_of_office ?? (!!p.ooo_from && !!p.ooo_to && p.ooo_from <= today() && today() <= p.ooo_to);

function EditPersonDialog({ person, all, full, onClose, onDone }: {
  person: Person; all: Person[]; full: boolean; onClose: () => void; onDone: (msg: string) => void;
}) {
  const [title, setTitle] = useState(person.title);
  const [from, setFrom] = useState(person.ooo_from ?? "");
  const [to, setTo] = useState(person.ooo_to ?? "");
  const [delegate, setDelegate] = useState(person.delegate_email ?? "");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const candidates = all.filter((p) => p.active && p.email !== person.email)
    .sort((a, b) => Number(b.function === person.function) - Number(a.function === person.function) || a.display_name.localeCompare(b.display_name));
  const datesErr = (from && !to) || (!from && to) ? "Give both dates, or clear both." : from && to && to < from ? "The return date is before the start." : null;

  const body: Record<string, unknown> = {};
  if (full && title.trim() !== person.title) body.title = title.trim();
  if ((from || null) !== person.ooo_from) body.ooo_from = from || null;
  if ((to || null) !== person.ooo_to) body.ooo_to = to || null;
  if ((delegate || null) !== person.delegate_email) body.delegate_email = delegate || null;
  const changed = Object.keys(body);

  const submit = async () => {
    setTried(true);
    if (datesErr || !reason.trim() || !changed.length) return;
    setBusy(true);
    setError(null);
    try {
      await apiPatch(`/people/${encodeURIComponent(person.email)}`, { ...body, reason: reason.trim() });
      onDone(`${person.display_name} updated.`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} testId="person-dialog" title={`Edit ${person.display_name}`}
      subtitle="Out-of-office dates and the delegate drive routing: while away, new approvals go to the delegate (else the rule backup, else the CoE queue)."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={() => void submit()} data-testid="person-save">{busy ? "Saving…" : "Save"}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {full && (
          <Field label="Title" className="sm:col-span-2">{(id) => <input id={id} value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} />}</Field>
        )}
        <Field label="Out of office from" error={tried ? datesErr : null}>{(id) => <input id={id} type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={INPUT} />}</Field>
        <Field label="Back on">{(id) => <input id={id} type="date" value={to} onChange={(e) => setTo(e.target.value)} className={INPUT} />}</Field>
        <Field label="Delegate while away" className="sm:col-span-2" hint="Same-function colleagues first.">
          {(id) => (
            <select id={id} value={delegate} onChange={(e) => setDelegate(e.target.value)} className={INPUT} data-testid="delegate-select">
              <option value="">No delegate</option>
              {delegate && !candidates.some((c) => c.email === delegate) && <option value={delegate}>{localPart(delegate)} (inactive)</option>}
              {candidates.map((c) => <option key={c.email} value={c.email}>{c.display_name} — {c.title}</option>)}
            </select>
          )}
        </Field>
        {(from || to) && (
          <div className="sm:col-span-2">
            <Button size="sm" variant="ghost" onClick={() => { setFrom(""); setTo(""); }} data-testid="clear-ooo">Clear out-of-office dates</Button>
          </div>
        )}
      </div>
      <div className="mt-3 space-y-3">
        {tried && !changed.length && <p className="text-ui-xs font-semibold text-warning">Nothing changed yet.</p>}
        <ReasonField value={reason} onChange={setReason} showError={tried} placeholder="e.g. Annual leave — my delegate covers" />
        <FormError error={error} />
      </div>
    </Dialog>
  );
}

function ActiveDialog({ person, onClose, onDone }: { person: Person; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const next = !person.active;
  const submit = async () => {
    setTried(true);
    if (!reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiPatch(`/people/${encodeURIComponent(person.email)}`, { active: next, reason: reason.trim() });
      onDone(`${person.display_name} is now ${next ? "active" : "inactive"}.`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} testId="active-dialog" title={next ? `Reactivate ${person.display_name}?` : `Deactivate ${person.display_name}?`}
      subtitle={next ? "Rules that point at them route to them again." : "Rules that point at them route to their backup (else the CoE queue) and the Insights tab proposes a rule fix. Open steps stay where they are."}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant={next ? "primary" : "danger"} disabled={busy} onClick={() => void submit()} data-testid="active-confirm">{busy ? "Saving…" : next ? "Reactivate" : "Deactivate"}</Button></>}>
      <ReasonField value={reason} onChange={setReason} showError={tried} placeholder={next ? "e.g. Back in the role" : "e.g. Moved to Treasury"} />
      <div className="mt-3"><FormError error={error} /></div>
    </Dialog>
  );
}

function AddPersonDialog({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const { reference } = useAppState();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [fn, setFn] = useState<PersonFunction>("FINANCE");
  const [franchise, setFranchise] = useState("");
  const [region, setRegion] = useState("");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const clean = email.trim().toLowerCase();
  const submit = async () => {
    setTried(true);
    if (!isEmail(clean) || !name.trim() || !title.trim() || !reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost("/people", { email: clean, display_name: name.trim(), title: title.trim(), function: fn, franchise: franchise || null, region: region || null, reason: reason.trim() });
      onDone(`${name.trim()} added to the directory.`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} testId="add-person-dialog" width={620} title="Add a person"
      subtitle="Add a real workspace user (or anyone by email) so routing rules can point at them and they can act on requests."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon={<Plus size={14} />} disabled={busy} onClick={() => void submit()} data-testid="add-person-save">{busy ? "Adding…" : "Add person"}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Email" className="sm:col-span-2" error={tried && !isEmail(clean) ? "Enter a full email address." : null}>
          {(id) => <WorkspaceUserPicker id={id} value={email} onChange={setEmail} onPick={(u) => { if (u.display_name && !name) setName(u.display_name); }} />}
        </Field>
        <Field label="Display name" error={tried && !name.trim() ? "Required." : null}>{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} className={INPUT} />}</Field>
        <Field label="Title" error={tried && !title.trim() ? "Required." : null}>{(id) => <input id={id} value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} placeholder="e.g. Finance Controller — Vision LATAM" />}</Field>
        <Field label="Function">
          {(id) => <select id={id} value={fn} onChange={(e) => setFn(e.target.value as PersonFunction)} className={INPUT}>
            {FUNCTIONS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>}
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Franchise">{(id) => <select id={id} value={franchise} onChange={(e) => setFranchise(e.target.value)} className={INPUT}>
            <option value="">Any</option>{(reference?.franchises ?? []).map((f) => <option key={f} value={f}>{f}</option>)}</select>}</Field>
          <Field label="Region">{(id) => <select id={id} value={region} onChange={(e) => setRegion(e.target.value)} className={INPUT}>
            <option value="">Any</option>{(reference?.regions ?? []).map((r) => <option key={r} value={r}>{r}</option>)}</select>}</Field>
        </div>
      </div>
      <div className="mt-3 space-y-3">
        <ReasonField value={reason} onChange={setReason} showError={tried} placeholder="e.g. New Vision LATAM controller — closes the routing gap" />
        <FormError error={error} />
      </div>
    </Dialog>
  );
}

type Open = { kind: "edit" | "active"; person: Person } | { kind: "add" } | null;

export function PeopleCard({ dir, delay = 0 }: { dir: ApiState<Person[]>; delay?: number }) {
  const { reloadPeople } = useAppState();
  const access = useGovernAccess();
  const [q, setQ] = useState("");
  const [awayOnly, setAwayOnly] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const all = useMemo(() => (Array.isArray(dir.data) ? dir.data : []), [dir.data]);
  const blocked = readOnlyReason(access, dir.source, "Admins and coordinators");
  const full = blocked === null;
  const writable = !access.kiosk && dir.source !== "synthetic" && !!access.me;
  const mayEdit = (p: Person) => writable && (full || access.me?.email === p.email);
  const done = (m: string) => { setOpen(null); setMsg(m); dir.reload(); reloadPeople(); };

  const s = q.trim().toLowerCase();
  const shown = all.filter((p) => (!awayOnly || awayNow(p)) && (!s || [p.display_name, p.email, p.title, p.franchise ?? "", p.region ?? ""].some((v) => v.toLowerCase().includes(s))));
  const awayCount = all.filter(awayNow).length;
  const inactiveCount = all.filter((p) => !p.active).length;
  const name = (email: string | null) => (email ? all.find((p) => p.email === email)?.display_name ?? localPart(email) : "");

  let body;
  if (dir.loading && !dir.data) body = <SkeletonCard lines={6} />;
  else if (dir.error && !dir.data) body = <ErrorState compact error={dir.error} title="The directory could not load" onRetry={dir.reload} />;
  else if (!all.length) body = <EmptyState compact title="No people in the directory" message="Add the approvers, planners and CoE leads the routing rules point at." />;
  else {
    body = (
      <div className="space-y-4">
        {FUNCTIONS.map((f) => {
          const group = shown.filter((p) => p.function === f.id).sort((a, b) => Number(b.active) - Number(a.active) || a.display_name.localeCompare(b.display_name));
          if (!group.length) return null;
          return (
            <section key={f.id} aria-label={f.label} data-testid={`people-${f.id}`}>
              <h3 className="mb-1 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">{f.label} · {group.length}</h3>
              <ul className="divide-y divide-border/60 rounded-lg border border-border/70">
                {group.map((p) => (
                  <li key={p.email} className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 ${p.active ? "" : "opacity-60"}`} data-testid="person-row" data-email={p.email}>
                    <PersonChip person={ref(p)} size={26} showTitle className="min-w-[14rem] flex-1" />
                    <span className="font-mono text-ui-2xs text-muted-foreground">{[p.franchise, p.region].filter(Boolean).join(" · ") || "all franchises · all regions"}</span>
                    {!p.active && <StatusChip status="INACTIVE" tone="neutral" />}
                    {p.ooo_from && p.ooo_to && (
                      <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-px text-ui-2xs font-semibold ${awayNow(p) ? "border-info/40 bg-info/10 text-info" : "border-border text-muted-foreground"}`} data-testid="ooo">
                        <PlaneTakeoff size={11} /> {awayNow(p) ? "away" : "planned"} {date(p.ooo_from)} – {date(p.ooo_to)}
                      </span>
                    )}
                    {p.delegate_email && <span className="text-ui-2xs text-muted-foreground">delegate <b className="text-foreground">{name(p.delegate_email)}</b></span>}
                    <span className="ml-auto inline-flex gap-1">
                      {mayEdit(p) && <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "edit", person: p })} aria-label={`Edit ${p.display_name}`}>Edit</Button>}
                      {mayEdit(p) && full && (
                        <Button size="sm" variant="ghost" icon={p.active ? <UserX size={13} /> : <UserCheck size={13} />} onClick={() => setOpen({ kind: "active", person: p })}
                          aria-label={`${p.active ? "Deactivate" : "Reactivate"} ${p.display_name}`}>{p.active ? "Deactivate" : "Reactivate"}</Button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {shown.length === 0 && <EmptyState compact title="Nobody matches" message="Clear the search or the away filter." />}
      </div>
    );
  }
  return (
    <Card title="People directory" icon={<Users size={16} />} delay={delay} testId="people-card"
      subtitle={`${all.length} people · ${awayCount} away today · ${inactiveCount} inactive. Approvers are resolved from here at routing time.`}
      actions={
        <>
          <label className="relative inline-flex items-center">
            <span className="sr-only">Search people</span>
            <Search size={13} className="pointer-events-none absolute left-2 text-muted-foreground" aria-hidden="true" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, title, franchise…"
              className="w-48 rounded-lg border border-border bg-background/60 py-1 pl-7 pr-2 text-ui-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          </label>
          <FilterChip active={awayOnly} onClick={() => setAwayOnly((v) => !v)} count={awayCount}>Away today</FilterChip>
          {full && <Button size="sm" variant="primary" icon={<Plus size={13} />} onClick={() => setOpen({ kind: "add" })}>Add person</Button>}
        </>
      }>
      <div className="space-y-3">
        {blocked && <ReadOnlyNote testId="people-read-only">{blocked}{writable && access.me?.person ? " You can still edit your own out-of-office dates and delegate." : ""}</ReadOnlyNote>}
        {msg && <p role="status" className="rounded-lg border border-success/35 bg-success/10 px-3 py-2 text-ui-xs font-semibold text-success" data-testid="people-result">{msg}</p>}
        {body}
      </div>
      {open?.kind === "edit" && <EditPersonDialog person={open.person} all={all} full={full} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === "active" && <ActiveDialog person={open.person} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === "add" && <AddPersonDialog onClose={() => setOpen(null)} onDone={done} />}
    </Card>
  );
}
