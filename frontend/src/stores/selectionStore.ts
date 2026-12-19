import { useSyncExternalStore } from "react";

export interface AddToGraphRequest {
  nonce: number;
  assetIds: string[];
}
export interface RevealRequest {
  nonce: number;
  assetId: string;
  packageName: string;
  namespacePath: string;
  assetType: string;
}

export interface SelectionState {
  instanceId: string | null;
  selectedAssetIds: string[];
  anchorAssetId: string | null;
  /** Asset shown in the details pane. */
  activeAssetId: string | null;
  /** Package shown in the details pane when no asset is active (click on a package row). */
  activePackage: string | null;
  /** Latest "add to graph" request; consumers compare `nonce` with the last one they handled. */
  addRequest: AddToGraphRequest | null;
  revealRequest: RevealRequest | null;
  /** Text of the Ticket filter field (raw; trimmed and debounced by its consumers). Kept across instances. */
  ticketFilter: string;
}

const initial: SelectionState = {
  instanceId: null,
  selectedAssetIds: [],
  anchorAssetId: null,
  activeAssetId: null,
  activePackage: null,
  addRequest: null,
  revealRequest: null,
  ticketFilter: "",
};

let state: SelectionState = initial;
let nonce = 0;
const listeners = new Set<() => void>();

function set(patch: Partial<SelectionState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export const selectionStore = {
  getState: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  setInstance(instanceId: string | null) {
    if (instanceId === state.instanceId) return;
    set({ instanceId, selectedAssetIds: [], anchorAssetId: null, activeAssetId: null, activePackage: null, revealRequest: null });
  },
  setSelected(ids: string[], anchor: string | null = ids[ids.length - 1] ?? null) {
    set({ selectedAssetIds: ids, anchorAssetId: anchor });
  },
  setActive: (id: string | null) => set(id ? { activeAssetId: id, activePackage: null } : { activeAssetId: null }),
  setActivePackage: (name: string | null) => set({ activePackage: name, activeAssetId: null }),
  /** Select + show details for one asset (used for click-to-navigate). */
  focusAsset(id: string) {
    set({ selectedAssetIds: [id], anchorAssetId: id, activeAssetId: id, activePackage: null });
  },
  requestAddToGraph(assetIds: string[]) {
    if (assetIds.length) set({ addRequest: { nonce: ++nonce, assetIds } });
  },
  setTicketFilter: (ticketFilter: string) => set({ ticketFilter }),
  requestReveal(r: Omit<RevealRequest, "nonce">) {
    set({ revealRequest: { ...r, nonce: ++nonce } });
  },
  reset() {
    state = initial;
    listeners.forEach((l) => l());
  },
};

export function useSelection<T>(selector: (s: SelectionState) => T): T {
  return useSyncExternalStore(selectionStore.subscribe, () => selector(state));
}
