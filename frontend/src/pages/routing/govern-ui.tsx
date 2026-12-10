// Primitives shared by the Govern pages (Routing Rules, Admin): modal + side drawer, form fields, the required
// reason box, write-error wording (400 → 503 → 403 → 409) and who may change what. Kept inside the FE-C area.
import { motion, useReducedMotion } from "framer-motion";
import { Lock, TriangleAlert, X } from "lucide-react";
import { ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useAppState } from "../../context/AppState";
import { ApiError } from "../../lib/api";
import type { Me, Person, Source } from "../../lib/types";

export const INPUT =
  "w-full rounded-lg border border-input bg-background/70 px-2.5 py-1.5 text-ui-sm outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60";

/** Centered modal (or right-side drawer): Esc / backdrop closes, focus moves in and returns to the opener. */
export function Dialog({ open, onClose, title, subtitle, children, footer, side = "center", width = 560, testId = "dialog" }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  side?: "center" | "right";
  width?: number;
  testId?: string;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => {
      const first = panel.current?.querySelector<HTMLElement>("[data-autofocus], input:not([disabled]), select:not([disabled]), textarea:not([disabled])");
      (first ?? panel.current)?.focus();
    }, 20);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close.current(); };
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      document.removeEventListener("keydown", onKey);
      if (opener && typeof opener.focus === "function") opener.focus();
    };
  }, [open]);
  if (!open || typeof document === "undefined") return null;
  const right = side === "right";
  return createPortal(
    <div className={`fixed inset-0 z-[1200] flex ${right ? "justify-end" : "items-start justify-center overflow-y-auto p-4 pt-[8vh]"}`}>
      <motion.div className="fixed inset-0 bg-background/70 backdrop-blur-[2px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
        transition={{ duration: still ? 0 : 0.2 }} onClick={onClose} aria-hidden="true" />
      <motion.div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-testid={testId}
        initial={right ? { x: still ? 0 : 48, opacity: 0 } : { y: still ? 0 : 12, opacity: 0 }} animate={right ? { x: 0, opacity: 1 } : { y: 0, opacity: 1 }}
        transition={still ? { duration: 0 } : { type: "spring", stiffness: 260, damping: 30 }}
        style={{ width: `min(100vw - ${right ? 0 : 32}px, ${width}px)` }}
        className={`relative flex flex-col border border-border bg-card shadow-2xl outline-none ${right ? "h-full border-y-0 border-r-0" : "max-h-[84vh] rounded-xl"}`}>
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-3.5">
          <div className="min-w-0">
            <h2 id={titleId} className="text-ui-lg font-bold leading-snug">{title}</h2>
            {subtitle && <p className="mt-0.5 text-ui-xs text-muted-foreground">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>}
      </motion.div>
    </div>,
    document.body,
  );
}

/** Label + control + optional hint / error. */
export function Field({ label, hint, error, children, className = "" }: { label: string; hint?: ReactNode; error?: string | null; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={`min-w-0 ${className}`}>
      <label htmlFor={id} className="mb-1 block text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground">{label}</label>
      {children(id)}
      {error ? <p className="mt-1 text-ui-2xs font-semibold text-destructive" role="alert">{error}</p>
        : hint ? <p className="mt-1 text-ui-2xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** The required "why" of every governed write (stored next to the change in the audit trail). */
export function ReasonField({ value, onChange, label = "Reason (required, kept in the audit trail)", placeholder = "Why this change?", showError }: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  placeholder?: string;
  /** show "required" once the user tried to submit */
  showError?: boolean;
}) {
  return (
    <Field label={label} error={showError && !value.trim() ? "A reason is required." : null}>
      {(id) => <textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} rows={2} maxLength={500} placeholder={placeholder}
        className={`${INPUT} resize-y`} data-testid="reason-input" />}
    </Field>
  );
}

/** A write failed: say what happened in the user's terms (validation · store/kiosk · permission · conflict). */
export function writeErrorText(e: unknown, conflict = "Someone else changed this since you opened it. Reload and apply your change again."): string {
  if (e instanceof ApiError) {
    if (e.status === 409) return e.code === "version_conflict" ? conflict : e.detail || "This change conflicts with the current state.";
    if (e.status === 403) return `Not allowed: ${e.detail || "your role cannot make this change."}`;
    if (e.status === 503) {
      if (e.code === "kiosk") return "The app is in read-only kiosk mode — nothing was saved.";
      return `The store is unavailable, nothing was saved. ${e.detail ?? ""}`.trim();
    }
    if (e.status === 0) return e.detail;
    return e.detail || e.message;
  }
  return e instanceof Error ? e.message : String(e);
}

export function FormError({ error, conflictText, testId = "form-error" }: { error: unknown; conflictText?: string; testId?: string }) {
  if (!error) return null;
  return (
    <div role="alert" data-testid={testId} className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive">
      <TriangleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />
      <span>{writeErrorText(error, conflictText)}</span>
    </div>
  );
}

/** Banner for read-only viewers (wrong role, kiosk, synthetic store). */
export function ReadOnlyNote({ children, testId = "read-only-note" }: { children: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId} className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-ui-xs text-muted-foreground">
      <Lock size={13} className="mt-px shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

/** Who may change governed data, from /api/me (the server re-checks every write). */
export interface GovernAccess {
  me: Me | null;
  /** admin / coordinator of the real user, or a CoE persona */
  canGovern: boolean;
  isAdmin: boolean;
  kiosk: boolean;
}

export function useGovernAccess(): GovernAccess {
  const { me } = useAppState();
  const kiosk = !!me?.kiosk;
  return { me, kiosk, isAdmin: !!me?.is_admin, canGovern: !!me && (me.is_admin || me.is_coordinator || me.can_coordinate) };
}

/** Why edits are off right now (null = they are on). */
export function readOnlyReason(access: GovernAccess, source: Source | null | undefined, who = "Admins and Demand CoE coordinators"): string | null {
  if (!access.me) return "Checking your access…";
  if (access.kiosk) return "Kiosk mode: the app is read-only, so changes are disabled.";
  if (source === "synthetic") return "The live store is unavailable, so this is the labelled synthetic view and changes are disabled until it is back.";
  if (!access.canGovern) return `You can view everything here. ${who} make changes — every change is versioned with a required reason.`;
  return null;
}

/** Email → directory person (active people from AppState). */
export function usePeopleIndex(extra: Person[] = []): Map<string, Person> {
  const { people } = useAppState();
  const m = new Map<string, Person>();
  for (const p of [...extra, ...people]) m.set(p.email, p);
  return m;
}

export const localPart = (email: string | null | undefined) => (email ? email.split("@")[0] : "");
