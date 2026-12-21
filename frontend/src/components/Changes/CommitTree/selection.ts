import type { CommitSelection } from "../../../stores/gitStore";
import type { LaneCommit } from "./lanes";

/**
 * Commits a selection covers in the loaded list (newest first). One commit: itself. A range: the backend compares
 * the parent of the OLDER end with the NEWER end, so both ends' changes are included; the rows highlighted are the
 * commits that range brings in, like `git log older^..newer`: the commits between the two ends that the newer end
 * reaches through its parents (a side line merged later is not in a range of the main line). When `byPosition` (a
 * filtered list, where parents are not listed): the rows between the two ends. An end not loaded: just the ends.
 */
export function selectedShas(commits: readonly LaneCommit[], sel: CommitSelection, byPosition = false): Set<string> {
  if (sel.kind === "none") return new Set();
  if (sel.kind === "commit") return new Set([sel.sha]);
  const index = new Map(commits.map((c, i) => [c.sha, i]));
  const a = index.get(sel.anchor);
  const h = index.get(sel.head);
  if (a === undefined || h === undefined) return new Set([sel.anchor, sel.head]);
  const [newer, older] = a < h ? [a, h] : [h, a];
  const between = commits.slice(newer, older + 1);
  if (byPosition) return new Set(between.map((c) => c.sha));

  const byId = new Map(commits.map((c) => [c.sha, c]));
  const walk = (start: string, stopAt: number) => {
    const seen = new Set<string>();
    const todo = [start];
    while (todo.length) {
      const s = todo.pop()!;
      const i = index.get(s);
      if (seen.has(s) || i === undefined || i > stopAt) continue;
      seen.add(s);
      todo.push(...byId.get(s)!.parents);
    }
    return seen;
  };
  // Ancestors of older^ are always listed below the older end, so "between and reachable from newer" is the set.
  const reach = walk(commits[newer].sha, older);
  const out = new Set(between.filter((c) => reach.has(c.sha)).map((c) => c.sha));
  out.add(commits[newer].sha).add(commits[older].sha);
  return out;
}

/**
 * Number of commits a range covers, only when it is known: the list is unfiltered (real history) and both ends are
 * loaded. Otherwise undefined (the summary then says "A range of commits selected").
 */
export function rangeCount(commits: readonly LaneCommit[], sel: CommitSelection, filtered: boolean): number | undefined {
  if (sel.kind !== "range" || filtered) return undefined;
  const shas = new Set(commits.map((c) => c.sha));
  if (!shas.has(sel.anchor) || !shas.has(sel.head)) return undefined;
  return selectedShas(commits, sel).size;
}

/** "1 commit selected", "3 commits selected" (count of the highlighted rows when known). */
export function selectionSummary(sel: CommitSelection, count?: number): string {
  if (sel.kind === "commit") return "1 commit selected";
  if (sel.kind === "range") return count ? `${count} commits selected` : "A range of commits selected";
  return "No commit selected";
}

/** "5 min ago", "3 d ago", ... ("" for an empty or broken date). */
export function relativeDate(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!iso || Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const units: [number, string][] = [[60, "min"], [3600, "h"], [86_400, "d"], [30 * 86_400, "mo"], [365 * 86_400, "y"]];
  let label = "min";
  let size = 60;
  for (const [u, l] of units) if (s >= u) [size, label] = [u, l];
  return `${Math.floor(s / size)} ${label} ago`;
}
