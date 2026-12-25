import { useSyncExternalStore } from "react";

/** Counts finished scans per instance, for views that do not load through react-query (the dependency graph). */
const ticks: Record<string, number> = {};
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const scanStore = {
  tick: (iid: string) => ticks[iid] ?? 0,
  finished(iid: string) {
    ticks[iid] = scanStore.tick(iid) + 1;
    listeners.forEach((l) => l());
  },
};

export const useScanTick = (iid: string | undefined) => useSyncExternalStore(subscribe, () => scanStore.tick(iid ?? ""));
