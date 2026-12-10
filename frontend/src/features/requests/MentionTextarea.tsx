// Textarea with @mention autocomplete from the directory: type "@" → filtered people → Enter / Tab / click inserts
// "@local.part" (the handle the backend resolves to a person, CONTRACT §6 comments). Esc closes the list only.
import { KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { Avatar } from "../../components/domain";
import type { Person } from "../../lib/types";

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
export const handleOf = (email: string) => email.split("@")[0] ?? email;

interface Token { start: number; query: string }

function tokenAt(text: string, caret: number): Token | null {
  const before = text.slice(0, caret);
  const m = /(^|[\s(,;])@([A-Za-z0-9._-]*)$/.exec(before);
  if (!m) return null;
  return { start: caret - m[2]!.length - 1, query: fold(m[2]!) };
}

export function MentionTextarea({ value, onChange, people, label, placeholder, rows = 3, onSubmit, disabled, testId = "mention-textarea", autoFocus, id, maxLength = 4000 }: {
  value: string;
  onChange: (v: string) => void;
  people: Person[];
  label: string;
  placeholder?: string;
  rows?: number;
  /** Cmd/Ctrl + Enter */
  onSubmit?: () => void;
  disabled?: boolean;
  testId?: string;
  autoFocus?: boolean;
  id?: string;
  maxLength?: number;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [token, setToken] = useState<Token | null>(null);
  const [hi, setHi] = useState(0);
  const listId = useId();

  const matches = useMemo(() => {
    if (!token) return [];
    const q = token.query;
    return people
      .filter((p) => !q || fold(handleOf(p.email)).includes(q) || fold(p.display_name).includes(q))
      .sort((a, b) => Number(fold(b.display_name).startsWith(q)) - Number(fold(a.display_name).startsWith(q)))
      .slice(0, 6);
  }, [token, people]);
  const open = !!token && matches.length > 0;

  const sync = (text: string, caret: number | null) => {
    const t = caret === null ? null : tokenAt(text, caret);
    setToken(t);
    if (!t || t.query !== token?.query) setHi(0);
  };

  const insert = (p: Person) => {
    const el = ref.current;
    if (!token || !el) return;
    const caret = el.selectionStart ?? value.length;
    const handle = `@${handleOf(p.email)} `;
    const next = value.slice(0, token.start) + handle + value.slice(caret);
    onChange(next);
    setToken(null);
    const pos = token.start + handle.length;
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    }, 0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => (h + 1) % matches.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => (h - 1 + matches.length) % matches.length); return; }
      if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey) || e.key === "Tab") { e.preventDefault(); insert(matches[Math.min(hi, matches.length - 1)]!); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setToken(null); return; }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && onSubmit) { e.preventDefault(); onSubmit(); }
  };

  return (
    <div className="relative">
      <textarea ref={ref} id={id} value={value} rows={rows} disabled={disabled} placeholder={placeholder} aria-label={label} maxLength={maxLength}
        autoFocus={autoFocus} data-autofocus={autoFocus ? "" : undefined} data-testid={testId}
        role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={listId} aria-multiline="true"
        aria-activedescendant={open ? `${listId}-${Math.min(hi, matches.length - 1)}` : undefined}
        onChange={(e) => { onChange(e.target.value); sync(e.target.value, e.target.selectionStart); }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) sync(e.currentTarget.value, e.currentTarget.selectionStart); }}
        onClick={(e) => sync(e.currentTarget.value, e.currentTarget.selectionStart)}
        onBlur={() => setTimeout(() => setToken(null), 120)}
        className="block w-full resize-y rounded-lg border border-input bg-background/60 px-3 py-2 text-ui-sm leading-relaxed outline-none placeholder:text-muted-foreground focus:border-ring disabled:opacity-60" />
      {open && (
        <ul id={listId} role="listbox" aria-label="Mention a person" data-testid="mention-list"
          className="absolute left-0 top-full z-[1300] mt-1 max-h-60 w-[min(100%,22rem)] overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-2xl">
          {matches.map((p, i) => (
            <li key={p.email} id={`${listId}-${i}`} role="option" aria-selected={i === hi}
              onMouseDown={(e) => { e.preventDefault(); insert(p); }} onMouseEnter={() => setHi(i)}
              className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 ${i === hi ? "bg-accent" : ""}`}>
              <Avatar person={p} size={22} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui-xs font-semibold">{p.display_name}{p.out_of_office ? <span className="ml-1 font-normal text-warning">· out of office</span> : null}</span>
                <span className="block truncate text-ui-2xs text-muted-foreground">@{handleOf(p.email)} · {p.title}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Comment body with @handles rendered as person chips (unknown handles stay plain text). */
export function MentionText({ body, people }: { body: string; people: Person[] }) {
  const parts: (string | { handle: string; person: Person | null })[] = [];
  const re = /@([A-Za-z0-9._%+-]+(?:@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)?)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    let handle = m[1]!;
    const trail = /[.\-_]+$/.exec(handle)?.[0] ?? "";
    if (trail) handle = handle.slice(0, -trail.length);
    if (m.index > 0 && /[A-Za-z0-9]/.test(body[m.index - 1]!)) continue; // part of an email address in prose
    const lower = handle.toLowerCase();
    const person = people.find((p) => p.email.toLowerCase() === lower || handleOf(p.email).toLowerCase() === lower) ?? null;
    if (m.index > last) parts.push(body.slice(last, m.index));
    parts.push({ handle, person });
    if (trail) parts.push(trail);
    last = m.index + m[0].length;
  }
  if (last < body.length) parts.push(body.slice(last));
  return (
    <span className="whitespace-pre-wrap break-words">
      {parts.map((p, i) => typeof p === "string" ? <span key={i}>{p}</span> : p.person ? (
        <span key={i} title={`${p.person.display_name} — ${p.person.title}`} data-testid="mention"
          className="rounded bg-primary/12 px-1 font-semibold text-primary">@{p.person.display_name}</span>
      ) : <span key={i} className="font-semibold">@{p.handle}</span>)}
    </span>
  );
}
