// Demo controls (admin): re-seed the app schema's demo data relative to today. Never touches roles or the audit trail.
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { Card } from "../../components/Card";
import { Button } from "../../components/ui";
import { useAppState } from "../../context/AppState";
import { apiPost } from "../../lib/api";
import { humanize, num } from "../../lib/format";
import { Dialog, FormError, ReadOnlyNote, ReasonField } from "../routing/govern-ui";

interface ResetResult { ok: boolean; counts: Record<string, number> }

export function DemoControls({ delay = 0, onReset }: { delay?: number; onReset: () => void }) {
  const { me, reloadPeople, reloadMe } = useAppState();
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<ResetResult | null>(null);
  const admin = !!me?.is_admin;

  const close = () => { setConfirm(false); setReason(""); setTried(false); setError(null); };
  const submit = async () => {
    setTried(true);
    if (!reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiPost<ResetResult>("/admin/reset-demo", { reason: reason.trim() });
      setResult(r);
      close();
      reloadPeople();
      reloadMe();
      onReset();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Demo controls" icon={<RotateCcw size={16} />} delay={delay} testId="demo-controls"
      subtitle="Bring the story back to its starting point before a walkthrough.">
      {!me ? null : !admin ? (
        <ReadOnlyNote testId="demo-read-only">Only app admins can reset the demo.</ReadOnlyNote>
      ) : (
        <div className="space-y-3">
          <p className="text-ui-xs leading-relaxed text-muted-foreground">
            Deletes and re-seeds the demo data of the app schema — people, routing rules, transfer waves, requests, approval steps, comments,
            notifications and activity — with dates relative to today. App admins and coordinators and the audit trail are never touched.
          </p>
          <Button variant="danger" icon={<RotateCcw size={14} />} onClick={() => setConfirm(true)} disabled={me.kiosk} data-testid="reset-open">Reset demo state</Button>
          {me.kiosk && <p className="text-ui-2xs text-muted-foreground">Kiosk mode: resets are disabled.</p>}
          {result && (
            <div role="status" className="rounded-lg border border-success/35 bg-success/10 px-3 py-2 text-ui-xs text-success" data-testid="reset-result">
              <b>Demo state re-seeded.</b>
              <span className="mt-1 flex flex-wrap gap-1">
                {Object.entries(result.counts ?? {}).map(([k, v]) => <span key={k} className="rounded bg-background/60 px-1.5 font-mono text-ui-2xs text-foreground">{humanize(k)} {num(v)}</span>)}
              </span>
            </div>
          )}
        </div>
      )}
      <Dialog open={confirm} onClose={close} testId="reset-dialog" title="Reset the demo state?"
        subtitle="Everyone using the app sees the reset immediately."
        footer={<><Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="danger" icon={<RotateCcw size={14} />} disabled={busy} onClick={() => void submit()} data-testid="reset-confirm">{busy ? "Resetting…" : "Reset demo state"}</Button></>}>
        <ul className="mb-3 list-disc space-y-1 pl-5 text-ui-sm">
          <li>Re-seeds people, routing rules (with their planted traps), transfer waves and the demo requests with their steps, threads and activity — relative to today.</li>
          <li>Anything created since the last reset is removed from the app schema.</li>
          <li><b>Never touches</b> app admins, coordinators or the audit trail; the reset itself is audited with your reason.</li>
        </ul>
        <ReasonField value={reason} onChange={setReason} showError={tried} placeholder="e.g. Fresh start before the Tuesday walkthrough" />
        <div className="mt-3"><FormError error={error} /></div>
      </Dialog>
    </Card>
  );
}
