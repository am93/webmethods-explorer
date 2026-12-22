import { useSyncExternalStore } from "react";

/** Set once the server has accepted a shutdown; there is no way back (except in tests). */
let stopped = false;
const listeners = new Set<() => void>();

function set(value: boolean): void {
  stopped = value;
  listeners.forEach((l) => l());
}

export const shutdownStore = {
  getState: () => stopped,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  markStopped: () => set(true),
  reset: () => set(false),
};

export const useStopped = () => useSyncExternalStore(shutdownStore.subscribe, shutdownStore.getState);
