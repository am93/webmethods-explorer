import { useSyncExternalStore } from "react";

/** localStorage key, next to the theme's "wm-explorer-theme". Values "on" / "off". */
export const TIPS_STORAGE_KEY = "wm-explorer-tips";

/**
 * Tips are on by default, except under vitest: there nothing is stored and the default is off, so the existing tests
 * never meet a random tip. Tests of the tip itself store "on" and call `tipsStore.refresh()`.
 */
export const defaultTipsEnabled = (mode: string): boolean => mode !== "test";
export const DEFAULT_TIPS_ENABLED = defaultTipsEnabled(import.meta.env.MODE);

/** Storage can be missing, blocked or hold junk: fall back to the default. */
export function readTipsEnabled(): boolean {
  try {
    const v = window.localStorage.getItem(TIPS_STORAGE_KEY);
    return v === "on" ? true : v === "off" ? false : DEFAULT_TIPS_ENABLED;
  } catch {
    return DEFAULT_TIPS_ENABLED;
  }
}

function writeTipsEnabled(on: boolean): void {
  try {
    window.localStorage.setItem(TIPS_STORAGE_KEY, on ? "on" : "off");
  } catch {
    // Best effort: the choice still applies for this session.
  }
}

let enabled = readTipsEnabled();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const tipsStore = {
  getEnabled: (): boolean => enabled,
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  setEnabled(on: boolean): void {
    writeTipsEnabled(on);
    if (on === enabled) return;
    enabled = on;
    emit();
  },
  /** Re-reads storage (tests). */
  refresh(): void {
    const next = readTipsEnabled();
    if (next === enabled) return;
    enabled = next;
    emit();
  },
};

export const useTipsEnabled = (): boolean => useSyncExternalStore(tipsStore.subscribe, tipsStore.getEnabled, tipsStore.getEnabled);
