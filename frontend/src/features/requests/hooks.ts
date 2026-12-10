import { useApi } from "../../hooks/useApi";
import type { WaveSummary } from "../../lib/types";

/** Transfer waves (GET /api/waves) for wave chips and pickers; tolerant of a missing / malformed list. */
export function useWaves() {
  const w = useApi<WaveSummary[]>("/waves");
  const list = Array.isArray(w.data) ? w.data.filter((x) => x && typeof x.wave_id === "string") : [];
  return { ...w, list };
}
