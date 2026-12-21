import { useSyncExternalStore } from "react";

/** Top-level view of the app: the dependency explorer (default), the release check or the git changes. */
export type AppView = "explorer" | "release" | "changes";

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
