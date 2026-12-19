import { useSyncExternalStore } from "react";

/** Top-level view of the app: the dependency explorer (default) or the release check. */
export type AppView = "explorer" | "release";

let view: AppView = "explorer";
const listeners = new Set<() => void>();

export const viewStore = {
  get: () => view,
  set(v: AppView) {
    if (v === view) return;
    view = v;
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** Tests. */
  reset() {
    viewStore.set("explorer");
  },
};

export const useAppView = (): AppView => useSyncExternalStore(viewStore.subscribe, viewStore.get);
