// Overlay plumbing for the drawer and dialogs: a layer stack so Esc and the focus trap only act on the top-most
// overlay (a confirm dialog opened from the drawer closes first), focus restore on close, and a portal.
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { ReactNode, RefObject, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";

const stack: number[] = [];
let seq = 0;

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute("data-focus-skip"));
}

/** Esc closes, Tab cycles inside `ref`, focus moves in on open and back to the opener on close. */
export function useLayer(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const id = ++seq;
    stack.push(id);
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusIn = setTimeout(() => {
      const root = ref.current;
      if (!root || root.contains(document.activeElement)) return;
      const target = root.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(root)[0] ?? root;
      target.focus();
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close.current();
        return;
      }
      if (e.key !== "Tab") return;
      const root = ref.current;
      if (!root) return;
      const items = focusables(root);
      if (!items.length) { e.preventDefault(); root.focus(); return; }
      const first = items[0]!, last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!root.contains(active)) { e.preventDefault(); first.focus(); return; }
      if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(focusIn);
      document.removeEventListener("keydown", onKey);
      const i = stack.indexOf(id);
      if (i >= 0) stack.splice(i, 1);
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [open, ref]);
}

export function Portal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

/** Centered modal dialog (confirmations, the new-request form). */
export function Modal({ open, onClose, title, subtitle, children, footer, size = "md", testId = "modal", icon }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  testId?: string;
  icon?: ReactNode;
}) {
  return (
    <Portal>
      <AnimatePresence>
        {open && <ModalPanel onClose={onClose} title={title} subtitle={subtitle} footer={footer} size={size} testId={testId} icon={icon}>{children}</ModalPanel>}
      </AnimatePresence>
    </Portal>
  );
}

const WIDTH = { sm: "max-w-md", md: "max-w-lg", lg: "max-w-3xl", xl: "max-w-5xl" } as const;

function ModalPanel({ onClose, title, subtitle, children, footer, size, testId, icon }: {
  onClose: () => void; title: ReactNode; subtitle?: ReactNode; children?: ReactNode; footer?: ReactNode;
  size: keyof typeof WIDTH; testId: string; icon?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  useLayer(ref, true, onClose);
  return (
    <div className="fixed inset-0 z-[1200] flex items-start justify-center overflow-y-auto p-3 pt-[8vh] sm:p-6 sm:pt-[10vh]">
      <motion.div className="fixed inset-0 bg-background/70 backdrop-blur-sm" aria-hidden="true" onClick={onClose}
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
      <motion.div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-testid={testId}
        initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8, scale: 0.98 }}
        transition={{ type: "spring", stiffness: 500, damping: 30 }}
        className={`glass relative z-[1] flex max-h-[84vh] w-full ${WIDTH[size]} flex-col rounded-xl shadow-2xl outline-none`}>
        <div className="flex items-start justify-between gap-3 border-b border-border/70 px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="flex items-center gap-2 text-ui-lg font-bold leading-snug">{icon}{title}</h2>
            {subtitle && <div className="mt-0.5 text-ui-xs text-muted-foreground">{subtitle}</div>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close dialog" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 px-4 py-3">{footer}</div>}
      </motion.div>
    </div>
  );
}
