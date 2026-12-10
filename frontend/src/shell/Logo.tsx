/** App mark: Databricks lava hexagon around two arrows (stock moving between regions). */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="hsl(var(--db-lava) / 0.12)" />
      <path d="M16 5 27 11.5v9L16 27 5 20.5v-9Z" fill="none" stroke="hsl(var(--db-lava))" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M10.5 13.5h10m0 0-3-3m3 3-3 3M21.5 18.5h-10m0 0 3-3m-3 3 3 3" stroke="hsl(var(--primary-strong))" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}
