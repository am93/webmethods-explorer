import { useSyncExternalStore } from "react";
import type { ChangesQuery } from "../api/gitTypes";

/**
 * What the Changes view compares: nothing, one commit (against its first parent), or a range between two selected
 * commits. A range keeps the user's two ends as clicked (`anchor` = first click, `head` = shift-click); the backend
 * accepts them in either order and answers which one is older (`range.from_sha`).
 */
export type CommitSelection =
  | { kind: "none" }
  | { kind: "commit"; sha: string }
  | { kind: "range"; anchor: string; head: string };

/** Commit list filters (sent to the backend as `q` / `author`). */
export interface CommitFilters {
  q: string;
  author: string;
}

export interface GitViewState {
  /** Instance the selection and filters belong to: another instance reads as empty. */
  iid: string | null;
  selection: CommitSelection;
  filters: CommitFilters;
}

export const NO_SELECTION: CommitSelection = { kind: "none" };
export const NO_FILTERS: CommitFilters = { q: "", author: "" };
const EMPTY: GitViewState = { iid: null, selection: NO_SELECTION, filters: NO_FILTERS };

let state: GitViewState = EMPTY;
const listeners = new Set<() => void>();

function set(next: GitViewState) {
  state = next;
  listeners.forEach((l) => l());
}

/** The state of `iid` (a fresh one when the stored state belongs to another instance). */
const of = (iid: string): GitViewState => (state.iid === iid ? state : { ...EMPTY, iid });

export const gitStore = {
  getState: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** Click: select one commit. */
  selectCommit(iid: string, sha: string) {
    set({ ...of(iid), selection: { kind: "commit", sha } });
  },
  /**
   * Shift-click: a range from the current anchor (the selected commit, or the range's anchor) to `sha`. Without an
   * anchor, or back on the anchor itself, it is a single commit.
   */
  extendTo(iid: string, sha: string) {
    const cur = of(iid);
    const anchor = cur.selection.kind === "commit" ? cur.selection.sha : cur.selection.kind === "range" ? cur.selection.anchor : null;
    set({ ...cur, selection: anchor && anchor !== sha ? { kind: "range", anchor, head: sha } : { kind: "commit", sha } });
  },
  /** Any selection, as is (e.g. a range chosen by keyboard). */
  setSelection(iid: string, selection: CommitSelection) {
    set({ ...of(iid), selection });
  },
  clearSelection(iid: string) {
    set({ ...of(iid), selection: NO_SELECTION });
  },
  setFilters(iid: string, patch: Partial<CommitFilters>) {
    const cur = of(iid);
    set({ ...cur, filters: { ...cur.filters, ...patch } });
  },
  /** Tests. */
  reset() {
    set(EMPTY);
  },
};

/** Query of `GET .../git/changes` for a selection (null = nothing selected). */
export function toChangesQuery(sel: CommitSelection): ChangesQuery | null {
  if (sel.kind === "commit") return { to: sel.sha };
  if (sel.kind === "range") return sel.anchor === sel.head ? { to: sel.head } : { from: sel.anchor, to: sel.head };
  return null;
}

/** The two selected ends ordered by a topological list (newest first): `older` is the one listed later. Ends not
 * in the list keep the clicked order (anchor as older). */
export function orderRange(shas: readonly string[], sel: Extract<CommitSelection, { kind: "range" }>): { older: string; newer: string } {
  const a = shas.indexOf(sel.anchor);
  const h = shas.indexOf(sel.head);
  return a >= 0 && h >= 0 && h > a ? { older: sel.head, newer: sel.anchor } : { older: sel.anchor, newer: sel.head };
}

const selectState = (iid: string | null) => (): GitViewState =>
  iid && state.iid === iid ? state : iid ? { ...EMPTY, iid } : EMPTY;

/** Selection of `iid` (none for another instance). */
export function useCommitSelection(iid: string | null): CommitSelection {
  return useSyncExternalStore(gitStore.subscribe, () => selectState(iid)().selection);
}

/** Commit list filters of `iid`. */
export function useCommitFilters(iid: string | null): CommitFilters {
  return useSyncExternalStore(gitStore.subscribe, () => selectState(iid)().filters);
}
