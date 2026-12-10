// Slide-over request drawer (Board, Inbox): framer spring from the right, Esc closes, focus trapped, focus restored.
import { AnimatePresence, motion } from "framer-motion";
import { useRef, useState } from "react";
import type { RequestDetail } from "../../lib/types";
import { Portal, useLayer } from "./Layer";
import { RequestView } from "./RequestView";
import { useRequestDetail } from "./useRequestDetail";

export interface RequestDrawerProps {
  requestId: string | null;
  onClose: () => void;
  /** called with the new RequestDetail after a successful workflow action (e.g. to refresh the board) */
  onChanged?: (detail: RequestDetail) => void;
}

export function RequestDrawer({ requestId, onClose, onChanged }: RequestDrawerProps) {
  // keep the last id while the panel animates out
  const [shownId, setShownId] = useState<string | null>(requestId);
  if (requestId && requestId !== shownId) setShownId(requestId);
  return (
    <Portal>
      <AnimatePresence>
        {requestId && shownId && <DrawerPanel key="request-drawer" requestId={shownId} onClose={onClose} onChanged={onChanged} />}
      </AnimatePresence>
    </Portal>
  );
}

function DrawerPanel({ requestId, onClose, onChanged }: { requestId: string; onClose: () => void; onChanged?: (d: RequestDetail) => void }) {
  const ref = useRef<HTMLElement | null>(null);
  const ctl = useRequestDetail(requestId);
  useLayer(ref, true, onClose);
  return (
    <div className="fixed inset-0 z-[1100]">
      <motion.div className="absolute inset-0 bg-background/55 backdrop-blur-[2px]" aria-hidden="true" onClick={onClose}
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
      <motion.aside ref={ref} role="dialog" aria-modal="true" aria-label={`Transfer request ${requestId}`} tabIndex={-1} data-testid="request-drawer"
        initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }} transition={{ type: "spring", stiffness: 260, damping: 32 }}
        className="absolute inset-y-0 right-0 flex w-full flex-col overflow-y-auto border-l border-border bg-background shadow-2xl outline-none sm:w-[min(880px,94vw)]">
        <RequestView ctl={ctl} variant="drawer" onClose={onClose} onChanged={onChanged} />
      </motion.aside>
    </div>
  );
}
