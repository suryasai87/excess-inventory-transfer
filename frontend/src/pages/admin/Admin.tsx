// Admin: who can change what (roles), who approves (people directory), the demo reset, the audit trail and the
// platform's health. Each card degrades on its own; a 403 renders a read-only notice instead of an error.
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "../../components/PageHeader";
import { useAppState } from "../../context/AppState";
import { useLiveReload } from "../../context/Live";
import { useApi } from "../../hooks/useApi";
import type { Person } from "../../lib/types";
import { AccessCard } from "./AccessCard";
import { AuditCard } from "./AuditCard";
import { DemoControls } from "./DemoControls";
import { HealthCard } from "./HealthCard";
import { PeopleCard } from "./PeopleCard";

export default function Admin() {
  const { identityKey, me } = useAppState();
  const dir = useApi<Person[]>("/people?include_inactive=true", [identityKey]);
  const [resetTick, setResetTick] = useState(0);
  useLiveReload(dir.reload, (e) => /person|people|reset/i.test(e.kind));
  return (
    <div data-testid="admin-page">
      <PageHeader title="Admin" icon={<ShieldCheck size={18} />} eyebrow="Govern" meta={dir}
        why="Who may change what, who approves, and how the platform is doing — every grant, revoke, directory change and reset carries a reason and lands in the audit trail." >
        {me && (
          <p className="mt-1 text-ui-xs text-muted-foreground" data-testid="admin-identity">
            Signed in as <span className="font-mono">{me.real_email}</span>
            {me.acting_as && <> · acting as <b>{me.acting_as.display_name}</b> (admin pages check the signed-in user)</>}
            {" · "}{me.roles.length ? me.roles.join(", ") : "no app role"}
          </p>
        )}
      </PageHeader>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <AccessCard delay={0} />
          <PeopleCard key={`people-${resetTick}`} dir={dir} delay={1} />
          <AuditCard key={`audit-${resetTick}`} delay={2} />
        </div>
        <div className="min-w-0 space-y-4">
          <HealthCard key={`health-${resetTick}`} delay={1} />
          <DemoControls delay={2} onReset={() => { dir.reload(); setResetTick((t) => t + 1); }} />
        </div>
      </div>
    </div>
  );
}
