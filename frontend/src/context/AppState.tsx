import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useApi } from "../hooks/useApi";
import { ACT_AS_KEY } from "../lib/api";
import type { Me, Person, Reference } from "../lib/types";

export type Theme = "dark" | "light";

export interface AppState {
  theme: Theme;
  toggleTheme: () => void;
  /** Persona email the user acts as (demo personas), null = the signed-in user. */
  actAs: string | null;
  setActAs: (email: string | null) => void;
  /** Bumps whenever the acting identity changes — add it to useApi deps of identity-dependent reads. */
  identityKey: string;
  me: Me | null;
  reloadMe: () => void;
  reference: Reference | null;
  /** Active directory people (for the persona switcher, reroute pickers, @mentions). */
  people: Person[];
  reloadPeople: () => void;
}

const Ctx = createContext<AppState | null>(null);

const read = (k: string): string | null => {
  try { return localStorage.getItem(k); } catch { return null; }
};
const write = (k: string, v: string | null) => {
  try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ }
};

export const STORAGE = { theme: "eit-theme", actAs: ACT_AS_KEY, sidebar: "eit-sidebar-collapsed" } as const;

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => (read(STORAGE.theme) === "light" ? "light" : "dark"));
  const [actAs, setActAsState] = useState<string | null>(() => read(STORAGE.actAs));

  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle("dark", theme === "dark");
    el.classList.toggle("light", theme === "light");
    write(STORAGE.theme, theme);
  }, [theme]);

  const toggleTheme = useCallback(() => setTheme((t) => (t === "dark" ? "light" : "dark")), []);
  const setActAs = useCallback((email: string | null) => {
    write(STORAGE.actAs, email);
    setActAsState(email);
  }, []);
  const identityKey = actAs ?? "self";

  const me = useApi<Me>("/me", [identityKey]);
  const reference = useApi<Reference>("/reference");
  const people = useApi<Person[]>("/people");

  // A persisted persona the server no longer honours (demo personas off, person removed) is dropped.
  useEffect(() => {
    if (actAs && me.data && !me.loading && (!me.data.demo_personas || (me.data.acting_as?.email ?? null) !== actAs)) setActAs(null);
  }, [actAs, me.data, me.loading, setActAs]);

  const value = useMemo<AppState>(() => ({
    theme, toggleTheme, actAs, setActAs, identityKey,
    me: me.data, reloadMe: me.reload, reference: reference.data,
    people: (people.data ?? []).filter((p) => p.active), reloadPeople: people.reload,
  }), [theme, toggleTheme, actAs, setActAs, identityKey, me.data, me.reload, reference.data, people.data, people.reload]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAppState(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAppState must be used inside <AppStateProvider>");
  return v;
}

/** Display name of a person email from the directory (falls back to the local part). */
export function usePersonName(email: string | null | undefined): string | null {
  const { people } = useAppState();
  if (!email) return null;
  return people.find((p) => p.email === email)?.display_name ?? email.split("@")[0];
}
