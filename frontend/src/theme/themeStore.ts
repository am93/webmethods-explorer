import { useEffect, useSyncExternalStore } from "react";
import { DEFAULT_PREF, STORAGE_KEY, getTheme, isThemePref, type Scheme, type Theme, type ThemeId, type ThemePref } from "./themes";

const QUERY = "(prefers-color-scheme: dark)";

export interface ThemeState {
  /** What the user picked (may be "system"). */
  pref: ThemePref;
  /** The concrete theme in effect. */
  id: ThemeId;
  theme: Theme;
  /** The real OS colour scheme (independent of the chosen theme). */
  os: Scheme;
}

export function resolveTheme(pref: ThemePref, systemDark: boolean): ThemeId {
  return pref === "system" ? (systemDark ? "dark" : "light") : pref;
}

/** Storage can be missing, blocked (privacy modes) or hold junk: always fall back to System. */
export function readStoredPref(): ThemePref {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return isThemePref(v) ? v : DEFAULT_PREF;
  } catch {
    return DEFAULT_PREF;
  }
}

function writeStoredPref(pref: ThemePref): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Persistence is best effort; the theme still applies for this session.
  }
}

const mq = (): MediaQueryList | null => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(QUERY) : null);
/** Without matchMedia (very old browsers, jsdom) System resolves to Dark, the original look. */
const systemPrefersDark = (): boolean => mq()?.matches ?? true;

const build = (pref: ThemePref, systemDark: boolean): ThemeState => {
  const id = resolveTheme(pref, systemDark);
  return { pref, id, theme: getTheme(id), os: systemDark ? "dark" : "light" };
};

let systemDark = systemPrefersDark();
let state = build(readStoredPref(), systemDark);
const listeners = new Set<() => void>();

function commit(next: ThemeState): void {
  if (next.pref === state.pref && next.id === state.id && next.os === state.os) return;
  state = next;
  listeners.forEach((l) => l());
}

export const themeStore = {
  getState: (): ThemeState => state,
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  setPref(pref: ThemePref): void {
    writeStoredPref(pref);
    commit(build(pref, systemDark));
  },
  setSystemDark(dark: boolean): void {
    systemDark = dark;
    commit(build(state.pref, dark));
  },
  /** Re-reads storage and the OS scheme (used by tests and the cross-tab `storage` event). */
  refresh(): void {
    systemDark = systemPrefersDark();
    commit(build(readStoredPref(), systemDark));
  },
};

export function applyThemeToDom(id: ThemeId, root: HTMLElement = document.documentElement): void {
  root.setAttribute("data-theme", id);
}

export const useThemeState = (): ThemeState => useSyncExternalStore(themeStore.subscribe, themeStore.getState, themeStore.getState);

/** Convenience for components that only need colours. */
export const useTheme = (): Theme => useThemeState().theme;

/**
 * Mount once (App): mirrors the resolved theme onto <html data-theme>, follows OS scheme changes while
 * "System" is selected and follows other tabs changing the stored choice. Everything is cleaned up on unmount.
 */
export function useThemeSync(): void {
  const { id } = useThemeState();
  useEffect(() => { applyThemeToDom(id); }, [id]);
  useEffect(() => {
    const q = mq();
    const onScheme = (e: MediaQueryListEvent) => themeStore.setSystemDark(e.matches);
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === STORAGE_KEY) themeStore.refresh(); };
    // Re-sync in case the OS scheme or storage changed between module load and mount.
    themeStore.refresh();
    q?.addEventListener("change", onScheme);
    window.addEventListener("storage", onStorage);
    return () => {
      q?.removeEventListener("change", onScheme);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
}
