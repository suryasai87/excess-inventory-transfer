// Email box with a debounced workspace-directory search (GET /access/workspace-users?q=). Any email works — the
// search only helps; when it does not find the typed email the picker says it is not a workspace user yet.
import { LoaderCircle, TriangleAlert, UserSearch } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, apiGet, withQuery } from "../../lib/api";
import type { WorkspaceUser } from "../../lib/types";
import { INPUT } from "../routing/govern-ui";

export const DEBOUNCE_MS = 300;
/** Quotes and backslashes never reach the directory filter. */
export const cleanQuery = (q: string) => q.replace(/["'`\\]/g, "").trim();
export const isEmail = (v: string) => /^[^\s@"'\\]+@[^\s@"'\\]+\.[^\s@"'\\]+$/.test(v.trim());

interface SearchResult { users: WorkspaceUser[]; source: "scim" | "none"; reason: string | null }
type State = "idle" | "searching" | "done" | "unavailable";

export function WorkspaceUserPicker({ id, value, onChange, onPick, placeholder = "name or email@company" }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  /** a directory hit was chosen (email + display name) */
  onPick?: (u: WorkspaceUser) => void;
  placeholder?: string;
}) {
  const [results, setResults] = useState<WorkspaceUser[]>([]);
  const [state, setState] = useState<State>("idle");
  const [note, setNote] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const seq = useRef(0);
  const listId = useId();

  useEffect(() => {
    const q = cleanQuery(value);
    if (q.length < 2) { setResults([]); setState("idle"); return undefined; }
    const my = ++seq.current;
    const t = setTimeout(() => {
      setState("searching");
      apiGet<SearchResult>(withQuery("/access/workspace-users", { q }))
        .then((r) => {
          if (my !== seq.current) return;
          setResults(Array.isArray(r?.users) ? r.users : []);
          setState(r?.source === "none" ? "unavailable" : "done");
          setNote(r?.source === "none" ? r.reason ?? "The workspace directory is not searchable from the app." : null);
        })
        .catch((e: unknown) => {
          if (my !== seq.current) return;
          setResults([]);
          setState("unavailable");
          setNote(e instanceof ApiError && e.status === 403 ? "Only app admins can search the workspace directory." : "The workspace directory search is unavailable.");
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [value]);

  const typed = value.trim().toLowerCase();
  const unknown = isEmail(typed) && state === "done" && !results.some((u) => u.email.toLowerCase() === typed);
  const showList = open && results.length > 0 && !results.some((u) => u.email.toLowerCase() === typed);
  return (
    <div className="relative">
      <div className="relative">
        <UserSearch size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input id={id} value={value} autoComplete="off" spellCheck={false} placeholder={placeholder} data-testid="user-picker"
          role="combobox" aria-expanded={showList} aria-controls={listId} aria-autocomplete="list"
          onChange={(e) => { onChange(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
          className={`${INPUT} pl-8`} />
        {state === "searching" && <LoaderCircle size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin text-muted-foreground" aria-label="Searching" />}
      </div>
      {showList && (
        <ul id={listId} role="listbox" className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-border bg-popover py-1 shadow-xl" data-testid="user-results">
          {results.map((u) => (
            <li key={u.email} role="option" aria-selected={false}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(u.email); onPick?.(u); setOpen(false); }}
                className="flex w-full flex-col items-start px-3 py-1.5 text-left hover:bg-accent">
                <span className="text-ui-sm font-semibold">{u.display_name || u.email.split("@")[0]}</span>
                <span className="font-mono text-ui-2xs text-muted-foreground">{u.email}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {unknown && (
        <p className="mt-1 flex items-center gap-1 text-ui-2xs font-semibold text-warning" data-testid="not-workspace-user">
          <TriangleAlert size={12} aria-hidden="true" /> Not a workspace user yet — you can still use this email; it takes effect when they sign in.
        </p>
      )}
      {state === "unavailable" && note && <p className="mt-1 text-ui-2xs text-muted-foreground" data-testid="picker-note">{note} Type the full email.</p>}
    </div>
  );
}
