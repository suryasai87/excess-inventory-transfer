// Small transient notices (board drops, quick approvals). Polite live region; never steals focus.
import { AnimatePresence, motion } from "framer-motion";
import { CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Portal } from "./Layer";

export type ToastTone = "info" | "success" | "warning" | "danger";
export interface ToastItem { id: number; tone: ToastTone; title: string; message?: ReactNode }

export function useToasts(ttlMs = 6500) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const next = useRef(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const dismiss = useCallback((id: number) => {
    setToasts((t) => t.filter((x) => x.id !== id));
    const tm = timers.current.get(id);
    if (tm) clearTimeout(tm);
    timers.current.delete(id);
  }, []);
  const push = useCallback((t: Omit<ToastItem, "id">) => {
    const id = ++next.current;
    setToasts((prev) => [...prev.slice(-3), { ...t, id }]);
    timers.current.set(id, setTimeout(() => dismiss(id), ttlMs));
    return id;
  }, [dismiss, ttlMs]);
  useEffect(() => {
    const map = timers.current;
    return () => { map.forEach((tm) => clearTimeout(tm)); map.clear(); };
  }, []);
  return { toasts, push, dismiss };
}

const TONE: Record<ToastTone, { cls: string; icon: ReactNode }> = {
  info: { cls: "border-info/40", icon: <Info size={15} className="text-info" /> },
  success: { cls: "border-success/40", icon: <CircleCheck size={15} className="text-success" /> },
  warning: { cls: "border-warning/45", icon: <TriangleAlert size={15} className="text-warning" /> },
  danger: { cls: "border-destructive/45", icon: <TriangleAlert size={15} className="text-destructive" /> },
};

export function ToastViewport({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: number) => void }) {
  return (
    <Portal>
      <div className="pointer-events-none fixed bottom-4 right-4 z-[1500] flex w-[min(92vw,400px)] flex-col gap-2" role="status" aria-live="polite" data-testid="toasts">
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <motion.div key={t.id} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.3, ease: "easeOut" }} data-testid="toast" data-tone={t.tone}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-popover p-3 text-popover-foreground shadow-2xl ${TONE[t.tone].cls}`}>
              <span className="mt-0.5 shrink-0">{TONE[t.tone].icon}</span>
              <div className="min-w-0 flex-1">
                <div className="text-ui-sm font-semibold leading-snug">{t.title}</div>
                {t.message && <div className="mt-0.5 text-ui-xs leading-relaxed text-muted-foreground">{t.message}</div>}
              </div>
              <button type="button" onClick={() => onDismiss(t.id)} aria-label="Dismiss notice" className="rounded p-0.5 text-muted-foreground hover:text-foreground">
                <X size={14} />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Portal>
  );
}
