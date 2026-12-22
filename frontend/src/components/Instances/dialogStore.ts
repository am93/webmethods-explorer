import { useSyncExternalStore } from "react";

export type DialogKind = "instances" | "scans" | "settings" | "shutdown";
export interface DialogState {
  kind: DialogKind | null;
  /** Instances dialog: open straight into the "add" form. */
  add?: boolean;
  /** Scans dialog: preselect this instance. */
  instanceId?: string | null;
}

let state: DialogState = { kind: null };
const listeners = new Set<() => void>();

export const dialogStore = {
  getState: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  open(kind: DialogKind, opts: Omit<DialogState, "kind"> = {}) {
    state = { kind, ...opts };
    listeners.forEach((l) => l());
  },
  close() {
    state = { kind: null };
    listeners.forEach((l) => l());
  },
};

export const useDialog = () => useSyncExternalStore(dialogStore.subscribe, dialogStore.getState);
