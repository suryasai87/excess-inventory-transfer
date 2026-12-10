// Rules tab: every routing rule grouped by stage, with its flags; admins / coordinators edit (versioned, reason
// required), add rules and read each rule's history. Everyone else sees the same table read-only.
import { CheckCircle2, History, Pencil, Plus, Search } from "lucide-react";
import { useState } from "react";
import { Card } from "../../components/Card";
import { DataTable, type Column } from "../../components/DataTable";
import { PersonChip, StageBadge, STAGE_LABEL, STAGES } from "../../components/domain";
import { EmptyState } from "../../components/EmptyState";
import { StatusChip } from "../../components/StatusChip";
import { Button, FilterChip, Segmented } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import type { PersonRef, RoutingRule, Stage } from "../../lib/types";
import { localPart, ReadOnlyNote, usePeopleIndex } from "./govern-ui";
import { anyLabel, FlagBadge, valueBand } from "./routing-meta";
import { RuleForm } from "./RuleForm";
import { RuleHistory } from "./RuleHistory";

type StageFilter = "ALL" | Stage;

function matches(r: RoutingRule, q: string, name: (e: string | null) => string): boolean {
  if (!q) return true;
  const s = q.toLowerCase();
  return [r.rule_id, r.franchise, r.source_region, r.dest_region, r.notes, r.approver_email, r.backup_email ?? "", name(r.approver_email), name(r.backup_email)]
    .some((v) => v.toLowerCase().includes(s));
}

export function RulesTab({ rules, readOnly, onChanged, onReload }: {
  rules: RoutingRule[];
  /** why edits are off (null = the viewer may edit) */
  readOnly: string | null;
  onChanged: () => void;
  onReload: () => void;
}) {
  const { reference } = useAppState();
  const people = usePeopleIndex();
  const [stage, setStage] = useState<StageFilter>("ALL");
  const [q, setQ] = useState("");
  const [flagged, setFlagged] = useState(false);
  const [editing, setEditing] = useState<{ rule: RoutingRule | null; stage: Stage } | null>(null);
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const canEdit = readOnly === null;

  const personOf = (email: string | null, ref?: PersonRef | null): PersonRef | null => {
    if (!email) return null;
    if (ref && ref.email === email) return ref;
    const p = people.get(email);
    return p ? { email: p.email, display_name: p.display_name, title: p.title, avatar_hue: p.avatar_hue } : { email, display_name: localPart(email) };
  };
  const nameOf = (email: string | null) => (email ? people.get(email)?.display_name ?? localPart(email) : "");
  const inactive = (r: RoutingRule) => r.flags.includes("INACTIVE_APPROVER") || (people.size > 0 && !people.has(r.approver_email));

  const flaggedCount = rules.filter((r) => r.flags.length > 0).length;
  const visible = rules.filter((r) => (stage === "ALL" || r.stage === stage) && (!flagged || r.flags.length > 0) && matches(r, q.trim(), nameOf));

  const columns: Column<RoutingRule>[] = [
    { key: "rule_id", header: "Rule", width: 118, sortValue: (r) => r.rule_id, render: (r) => (
      <span className={`inline-flex flex-col leading-tight ${r.active ? "" : "opacity-60"}`}>
        <span className="font-mono text-ui-xs font-bold">{r.rule_id}</span>
        <span className="font-mono text-ui-2xs text-muted-foreground" data-testid="rule-version-tag">v{r.version}</span>
      </span>
    ) },
    { key: "franchise", header: "Franchise", render: (r) => <span className={r.franchise === "*" ? "text-muted-foreground" : "font-semibold"}>{anyLabel(r.franchise, "franchise")}</span> },
    { key: "lane", header: "Source → dest", sortValue: (r) => `${r.source_region}>${r.dest_region}`, render: (r) => (
      <span className="whitespace-nowrap font-mono text-ui-xs">
        <span className={r.source_region === "*" ? "text-muted-foreground" : ""}>{r.source_region === "*" ? "any" : r.source_region}</span>
        {" "}<span className="text-muted-foreground">→</span>{" "}
        <span className={r.dest_region === "*" ? "text-muted-foreground" : ""}>{r.dest_region === "*" ? "any" : r.dest_region}</span>
      </span>
    ) },
    { key: "value", header: "Value band", sortValue: (r) => r.min_value_usd, render: (r) => <span className="whitespace-nowrap font-mono text-ui-xs">{valueBand(r.min_value_usd, r.max_value_usd)}</span> },
    { key: "approver", header: "Approver", sortValue: (r) => nameOf(r.approver_email), render: (r) => {
      const off = inactive(r);
      return (
        <span data-testid={off ? "approver-inactive" : "approver"} title={off ? "Inactive — the engine assigns the backup" : undefined}
          className={off ? "line-through decoration-destructive/70 opacity-70" : ""}>
          <PersonChip person={personOf(r.approver_email, r.approver)} size={22} />
        </span>
      );
    } },
    { key: "backup", header: "Backup", sortValue: (r) => nameOf(r.backup_email), render: (r) => (r.backup_email ? <PersonChip person={personOf(r.backup_email)} size={20} /> : <span className="text-muted-foreground">—</span>) },
    { key: "sla_hours", header: "SLA", align: "right", render: (r) => <span className="font-mono">{r.sla_hours} h</span> },
    { key: "priority", header: "Prio", align: "right", title: "Lower wins", render: (r) => <span className="font-mono">{r.priority}</span> },
    { key: "active", header: "Active", sortValue: (r) => (r.active ? 1 : 0), render: (r) => <StatusChip status={r.active ? "ACTIVE" : "INACTIVE"} tone={r.active ? "success" : "neutral"} /> },
    { key: "flags", header: "Flags", sortValue: (r) => r.flags.length, render: (r) => (
      r.flags.length ? <span className="inline-flex flex-wrap gap-1">{r.flags.map((f) => <FlagBadge key={f} code={f} />)}</span> : <span className="text-muted-foreground">—</span>
    ) },
    { key: "notes", header: "Notes", sortable: false, render: (r) => <span className="line-clamp-2 max-w-[22rem] text-ui-xs text-muted-foreground" title={r.notes}>{r.notes || "—"}</span> },
    { key: "actions", header: <span className="sr-only">Actions</span>, sortable: false, align: "right", render: (r) => (
      <span className="inline-flex gap-1">
        {canEdit && (
          <button type="button" onClick={() => setEditing({ rule: r, stage: r.stage })} aria-label={`Edit ${r.rule_id}`}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"><Pencil size={13} /></button>
        )}
        <button type="button" onClick={() => setHistoryOf(r.rule_id)} aria-label={`History of ${r.rule_id}`}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"><History size={13} /></button>
      </span>
    ) },
  ];

  const stages = STAGES.filter((s) => stage === "ALL" || s === stage);
  return (
    <div className="space-y-4" data-testid="rules-tab">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<StageFilter> label="Stage" value={stage} onChange={setStage} size="sm"
          options={[{ value: "ALL", label: "All stages" }, ...STAGES.map((s) => ({ value: s, label: STAGE_LABEL[s] }))]} />
        <label className="relative inline-flex items-center">
          <span className="sr-only">Search rules</span>
          <Search size={13} className="pointer-events-none absolute left-2 text-muted-foreground" aria-hidden="true" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rule, franchise, approver…"
            className="w-52 rounded-lg border border-border bg-background/60 py-1 pl-7 pr-2 text-ui-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" />
        </label>
        <FilterChip active={flagged} onClick={() => setFlagged((f) => !f)} count={flaggedCount}>Flagged only</FilterChip>
        <div className="ml-auto flex items-center gap-2">
          {canEdit && <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={() => setEditing({ rule: null, stage: stage === "ALL" ? "FINANCE" : stage })}>Add rule</Button>}
        </div>
      </div>
      {readOnly && <ReadOnlyNote>{readOnly}</ReadOnlyNote>}
      {saved && (
        <div role="status" data-testid="rule-saved" className="flex items-center gap-2 rounded-lg border border-success/35 bg-success/10 px-3 py-2 text-ui-xs font-semibold text-success">
          <CheckCircle2 size={14} /> {saved}
        </div>
      )}
      {visible.length === 0 ? (
        <EmptyState title="No rules match" message="Clear the search or the flagged filter to see every rule." />
      ) : stages.map((s, i) => {
        const rows = visible.filter((r) => r.stage === s).sort((a, b) => a.priority - b.priority || a.rule_id.localeCompare(b.rule_id, undefined, { numeric: true }));
        if (!rows.length) return null;
        const info = reference?.stages.find((x) => x.stage === s);
        return (
          <Card key={s} delay={i} testId={`rules-${s}`}
            title={<span className="inline-flex items-center gap-2"><StageBadge stage={s} short={false} /> <span className="font-mono text-ui-xs font-semibold text-muted-foreground">{rows.length} rules</span></span>}
            subtitle={info ? `${info.checks} · default SLA ${info.default_sla_hours} h` : undefined}>
            <DataTable<RoutingRule> columns={columns} rows={rows} rowKey={(r) => r.rule_id} dense maxHeight="none" caption={`${STAGE_LABEL[s]} routing rules`} testId={`rules-table-${s}`} />
          </Card>
        );
      })}
      {editing && (
        <RuleForm open rule={editing.rule} initialStage={editing.stage} rules={rules} onClose={() => setEditing(null)} onReload={onReload}
          onSaved={(r, mode) => { setEditing(null); setSaved(mode === "create" ? `${r.rule_id} added (v${r.version}).` : `${r.rule_id} saved as v${r.version}.`); onChanged(); }} />
      )}
      <RuleHistory ruleId={historyOf} onClose={() => setHistoryOf(null)} />
    </div>
  );
}
