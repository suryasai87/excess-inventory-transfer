import { motion, useReducedMotion } from "framer-motion";
import { useMemo, useState } from "react";
import FlowDiagram from "../../components/FlowDiagram";
import { useElementWidth } from "../../hooks/useElementWidth";
import type { StageInfo } from "../../lib/types";
import { BANDS, buildNodes, EDGES, H, STEP_GROUPS, W, ZONE } from "./flowModel";

/**
 * The animated three-lane flow + the numbered STEPS legend. Hovering / focusing a legend card spotlights
 * its boxes in the diagram; clicking pins it. Reduced motion: no riding dots (dash flow is CSS-throttled).
 */
export function FlowCanvas({ stages }: { stages: StageInfo[] | null | undefined }) {
  const reduce = useReducedMotion();
  const [ref, containerW] = useElementWidth<HTMLDivElement>(W);
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const active = hover ?? pinned;
  const group = STEP_GROUPS.find((g) => g.id === active) ?? null;

  const nodes = useMemo(() => buildNodes(stages), [stages]);
  const edges = useMemo(() => (reduce ? EDGES.map((e) => ({ ...e, dots: 0 })) : EDGES), [reduce]);

  // FlowDiagram scales its canvas to the container (never up) and centres it at 1:1 — the bands follow suit.
  const scale = Math.min(1, containerW / W);
  const left = scale === 1 ? Math.max(0, (containerW - W) / 2) : 0;

  return (
    <div className="space-y-4">
      <div ref={ref} className="relative" data-testid="flow-canvas">
        <div aria-hidden="true" className="pointer-events-none absolute top-0"
          style={{ left, width: W, height: H, transform: scale < 1 ? `scale(${scale})` : undefined, transformOrigin: "top left" }}>
          {BANDS.map((b) => (
            <div key={b.id} className="absolute left-0 rounded-xl" data-testid="flow-band" data-band={b.id}
              style={{
                top: b.y, width: W, height: b.h,
                background: `linear-gradient(90deg, color-mix(in srgb, ${b.color} 10%, transparent), color-mix(in srgb, ${b.color} 3%, transparent) 70%)`,
                border: `1px solid color-mix(in srgb, ${b.color} 16%, transparent)`,
              }}>
              <div className="flex items-baseline gap-2 px-3 pt-2">
                <span className="text-[11px] font-extrabold uppercase tracking-[0.14em]" style={{ color: b.color }}>{b.label}</span>
                {b.hint && <span className="text-[10.5px] font-medium text-muted-foreground">{b.hint}</span>}
              </div>
              {b.caption && <p className="mt-6 max-w-[270px] px-3 text-[11px] leading-relaxed text-muted-foreground">{b.caption}</p>}
            </div>
          ))}
        </div>
        <FlowDiagram nodes={nodes} edges={edges} width={W} height={H} zone={ZONE}
          highlight={group?.nodes} badge={group ? `Steps ${group.range}` : undefined} />
      </div>

      <ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" aria-label="Steps" data-testid="flow-steps">
        {STEP_GROUPS.map((g, i) => {
          const on = active === g.id;
          return (
            <motion.li key={g.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: "easeOut", delay: 0.25 + i * 0.06 }}>
              <button type="button" aria-pressed={pinned === g.id} data-testid="flow-step-card"
                onMouseEnter={() => setHover(g.id)} onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(g.id)} onBlur={() => setHover(null)}
                onClick={() => setPinned((p) => (p === g.id ? null : g.id))}
                className="glass card-hover flex h-full w-full flex-col items-stretch justify-start rounded-xl p-3.5 text-left transition"
                style={on ? { borderColor: `color-mix(in srgb, ${g.color} 70%, transparent)`, boxShadow: `0 0 0 1px color-mix(in srgb, ${g.color} 45%, transparent), 0 10px 30px color-mix(in srgb, ${g.color} 14%, transparent)` } : undefined}>
                <span className="flex items-center gap-2">
                  <span className="shrink-0 whitespace-nowrap rounded-full px-2 py-px font-mono text-ui-2xs font-bold" style={{ background: `color-mix(in srgb, ${g.color} 16%, transparent)`, color: g.color }}>{g.range}</span>
                  <span className="text-ui-sm font-bold leading-tight">{g.title}</span>
                </span>
                <span className="mt-1.5 block text-ui-xs leading-relaxed text-muted-foreground">{g.text}</span>
              </button>
            </motion.li>
          );
        })}
      </ol>
      <p className="text-ui-2xs text-muted-foreground">Hover a step to spotlight it in the diagram; click to pin it.</p>
    </div>
  );
}
