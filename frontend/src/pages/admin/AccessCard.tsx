// App admins & coordinators: who holds which role and why (deployer / bootstrap / granted), grant to any email,
// revoke with a reason. Admin-only on the server (403 renders a read-only notice, never a crash).
import { KeyRound, ShieldCheck, UserMinus, UserPlus } from "lucide-react";
import { useState } from "react";
import { Avatar } from "../../components/domain";
import { Card } from "../../components/Card";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { SkeletonCard } from "../../components/Skeleton";
import { StatusChip, type Tone } from "../../components/StatusChip";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { useApi } from "../../hooks/useApi";
import { apiPost } from "../../lib/api";
import { ago, dateTime } from "../../lib/format";
import type { AccessList, AdminEntry } from "../../lib/types";
import { Dialog, Field, FormError, INPUT, ReadOnlyNote, ReasonField, localPart, usePeopleIndex } from "../routing/govern-ui";
import { isEmail, WorkspaceUserPicker } from "./WorkspaceUserPicker";

type Role = "admin" | "coordinator";
const SOURCE: Record<AdminEntry["source"], { label: string; tone: Tone; explain: string }> = {
  deployer: { label: "Deployer", tone: "primary", explain: "Deployed the app — admin automatically (EIT_PLATFORM_ADMINS)." },
  bootstrap: { label: "Bootstrap", tone: "violet", explain: "Configured at deploy time; cannot be revoked in-app." },
  granted: { label: "Granted", tone: "neutral", explain: "Granted in-app by an admin, with a reason." },
};

function EntryRow({ e, role, canRevoke, onRevoke }: { e: AdminEntry; role: Role; canRevoke: boolean; onRevoke: (e: AdminEntry, role: Role) => void }) {
  const people = usePeopleIndex();
  const p = people.get(e.email);
  const s = SOURCE[e.source] ?? SOURCE.granted;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-testid={`access-${role}`}>
      <Avatar person={{ email: e.email, display_name: p?.display_name ?? localPart(e.email), avatar_hue: p?.avatar_hue }} size={26} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-ui-sm font-semibold">{p?.display_name ?? e.email}</span>
          <span title={s.explain}><StatusChip status={e.source} tone={s.tone} label={s.label} /></span>
        </div>
        <div className="truncate font-mono text-ui-2xs text-muted-foreground">{e.email}</div>
        {(e.granted_by || e.reason) && (
          <div className="mt-0.5 text-ui-2xs text-muted-foreground">
            {e.granted_by && <>by <span className="font-mono">{e.granted_by}</span>{e.granted_at && <span title={dateTime(e.granted_at)}> · {ago(e.granted_at)}</span>}</>}
            {e.reason && <> · “{e.reason}”</>}
          </div>
        )}
      </div>
      {canRevoke && e.removable && (
        <Button size="sm" variant="ghost" icon={<UserMinus size={13} />} onClick={() => onRevoke(e, role)} aria-label={`Revoke ${role} from ${e.email}`}>Revoke</Button>
      )}
    </li>
  );
}

function GrantForm({ onDone }: { onDone: (msg: string) => void }) {
  const [role, setRole] = useState<Role>("coordinator");
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const clean = email.trim().toLowerCase();
  const submit = async () => {
    setTried(true);
    if (!isEmail(clean) || !reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost("/access/roles", { email: clean, role, reason: reason.trim() });
      onDone(`${clean} is now ${role === "admin" ? "an admin" : "a coordinator"}.`);
      setEmail("");
      setReason("");
      setTried(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="mt-3 space-y-3 rounded-lg border border-border/80 bg-background/30 p-3" onSubmit={(e) => { e.preventDefault(); void submit(); }} data-testid="grant-form">
      <div className="flex items-center gap-2 text-ui-xs font-bold uppercase tracking-wide text-muted-foreground"><UserPlus size={13} /> Grant a role</div>
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <Field label="Role">
          {(id) => (
            <select id={id} value={role} onChange={(e) => setRole(e.target.value as Role)} className={INPUT} data-testid="grant-role">
              <option value="coordinator">Coordinator</option>
              <option value="admin">Admin</option>
            </select>
          )}
        </Field>
        <Field label="Workspace user or any email" error={tried && !isEmail(clean) ? "Enter a full email address." : null}
          hint="Search the workspace directory, or type any email (any domain).">
          {(id) => <WorkspaceUserPicker id={id} value={email} onChange={setEmail} />}
        </Field>
      </div>
      <p className="text-ui-2xs text-muted-foreground">
        {role === "admin" ? "Admins manage access, reset the demo and read the audit trail." : "Coordinators edit routing rules and the people directory, run waves and act on anyone's behalf with a reason."}
      </p>
      <ReasonField value={reason} onChange={setReason} showError={tried} placeholder="e.g. Takes over the CoE routing queue in January" />
      <FormError error={error} />
      <div className="flex justify-end">
        <Button type="submit" variant="primary" icon={<KeyRound size={14} />} disabled={busy} data-testid="grant-submit">{busy ? "Granting…" : "Grant role"}</Button>
      </div>
    </form>
  );
}

function RevokeDialog({ target, onClose, onDone }: { target: { e: AdminEntry; role: Role } | null; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!target) return null;
  const submit = async () => {
    setTried(true);
    if (!reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost("/access/roles/revoke", { email: target.e.email, role: target.role, reason: reason.trim() });
      onDone(`${target.e.email} is no longer ${target.role === "admin" ? "an admin" : "a coordinator"}.`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} testId="revoke-dialog" title={`Revoke ${target.role} from ${target.e.email}?`}
      subtitle="They keep their directory entry and anything they already did; the grant history stays in the audit trail."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="danger" icon={<UserMinus size={14} />} disabled={busy} onClick={() => void submit()} data-testid="revoke-confirm">{busy ? "Revoking…" : "Revoke"}</Button></>}>
      <ReasonField value={reason} onChange={setReason} showError={tried} placeholder="e.g. Moved to another team" />
      <div className="mt-3"><FormError error={error} /></div>
    </Dialog>
  );
}

export function AccessCard({ delay = 0 }: { delay?: number }) {
  const { me, identityKey } = useAppState();
  const acc = useApi<AccessList>(me ? "/access/admins" : null, [identityKey]);
  const [revoking, setRevoking] = useState<{ e: AdminEntry; role: Role } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const forbidden = acc.error?.status === 403;
  const isAdmin = !!me?.is_admin;
  const storeDown = acc.data && !acc.data.store?.ok;
  const canWrite = isAdmin && !me?.kiosk && !storeDown;
  const done = (m: string) => { setMsg(m); setRevoking(null); acc.reload(); };

  let body;
  if (!me || (acc.loading && !acc.data)) body = <SkeletonCard lines={4} />;
  else if (forbidden || (!isAdmin && !acc.data)) {
    body = (
      <ReadOnlyNote testId="access-read-only">
        Only app admins see and manage roles. You are signed in as <b className="font-mono">{me.real_email}</b>
        {me.roles.length ? <> ({me.roles.join(", ")})</> : " with no app role"} — ask an admin to grant you one if you need it.
      </ReadOnlyNote>
    );
  } else if (acc.error && !acc.data) body = <ErrorState compact error={acc.error} title="Roles could not load" onRetry={acc.reload} />;
  else if (acc.data) {
    const admins = acc.data.admins ?? [];
    const coordinators = acc.data.coordinators ?? [];
    body = (
      <>
        {storeDown && <ReadOnlyNote>The role store is unavailable ({acc.data.store?.error ?? "unknown error"}): grants and revokes are off; deployer and bootstrap admins still work.</ReadOnlyNote>}
        {me.kiosk && <ReadOnlyNote>Kiosk mode: the app is read-only, so roles cannot change.</ReadOnlyNote>}
        {msg && <p role="status" className="rounded-lg border border-success/35 bg-success/10 px-3 py-2 text-ui-xs font-semibold text-success" data-testid="access-result">{msg}</p>}
        <div className="grid gap-4 md:grid-cols-2">
          <section aria-label="Admins">
            <h3 className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Admins · {admins.length}</h3>
            {admins.length ? <ul className="divide-y divide-border/60">{admins.map((e) => <EntryRow key={e.email} e={e} role="admin" canRevoke={canWrite} onRevoke={(x, r) => setRevoking({ e: x, role: r })} />)}</ul>
              : <EmptyState compact title="No admins listed" />}
          </section>
          <section aria-label="Coordinators">
            <h3 className="text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">Coordinators · {coordinators.length}</h3>
            {coordinators.length ? <ul className="divide-y divide-border/60">{coordinators.map((e) => <EntryRow key={e.email} e={e} role="coordinator" canRevoke={canWrite} onRevoke={(x, r) => setRevoking({ e: x, role: r })} />)}</ul>
              : <EmptyState compact title="No coordinators yet" message="Grant the Demand CoE leads so they can edit routing rules." />}
          </section>
        </div>
        {canWrite && <GrantForm onDone={done} />}
      </>
    );
  }
  return (
    <Card title="App admins & coordinators" icon={<ShieldCheck size={16} />} delay={delay} testId="access-card"
      subtitle="The deployer is admin automatically. Admins grant admin or coordinator to any email; every grant and revoke needs a reason and is audited.">
      <div className="space-y-3">{body}</div>
      <RevokeDialog key={revoking ? `${revoking.e.email}-${revoking.role}` : "none"} target={revoking} onClose={() => setRevoking(null)} onDone={done} />
    </Card>
  );
}
