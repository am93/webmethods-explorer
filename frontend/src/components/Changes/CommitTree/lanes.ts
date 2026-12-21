/**
 * Git-graph lanes of a commit list (newest first, never a parent before its child). Pure, so the drawing is tested
 * without a DOM. Each row says where its dot is and which line segments cross it: a row draws itself in a small
 * fixed-height SVG (top half = lines coming down into the row, bottom half = lines leaving it).
 */

export interface LaneCommit {
  sha: string;
  /** First parent first. May name commits not in the list (filter, paging, shallow clone). */
  parents: string[];
}

export interface LaneRow {
  /** Column of the commit's dot. */
  col: number;
  /** Lanes that pass straight through the row without touching the dot. */
  through: number[];
  /** Lanes that end at the dot coming from above (the dot's children). */
  mergeIn: number[];
  /** Lanes the dot continues into below (its parents). */
  branchOut: number[];
  /** Some parent is not drawn (outside the list, or over the lane cap): a short stub below the dot. */
  stub: boolean;
  /** No free column was left: the dot sits in an overflow column (`col` = the lane cap) without lines, drawn as a
   * hollow marker. */
  capped: boolean;
}

export interface LaneLayout {
  rows: LaneRow[];
  /** Columns used by the widest row (>= 1 when there are rows). */
  width: number;
}

export interface LaneOptions {
  /** At most this many columns; more parallel lines degrade to stubs (an octopus merge, many open branches). */
  maxLanes?: number;
  /** The list is cut (more pages follow): a parent not loaded yet keeps its lane open to the bottom. */
  openEnded?: boolean;
  /** Filtered list: rows are not contiguous history, so every dot sits in column 0 without lines. */
  flat?: boolean;
}

export const MAX_LANES = 6;

const firstFree = (lanes: (string | null)[]) => {
  const i = lanes.indexOf(null);
  return i >= 0 ? i : lanes.length;
};

export function computeLanes(commits: readonly LaneCommit[], opts: LaneOptions = {}): LaneLayout {
  const max = opts.maxLanes ?? MAX_LANES;
  if (opts.flat) {
    return { rows: commits.map(() => ({ col: 0, through: [], mergeIn: [], branchOut: [], stub: false, capped: false })), width: commits.length ? 1 : 0 };
  }
  const known = new Set(commits.map((c) => c.sha));
  /** lanes[i] = sha the line in column i is heading to (null = free column). */
  const lanes: (string | null)[] = [];
  const rows: LaneRow[] = [];
  let width = 0;

  for (const c of commits) {
    const before = lanes.slice();
    const mergeIn = before.flatMap((s, i) => (s === c.sha ? [i] : []));
    const through = before.flatMap((s, i) => (s !== null && s !== c.sha ? [i] : []));
    for (const i of mergeIn) lanes[i] = null;

    let col = mergeIn.length ? mergeIn[0] : firstFree(lanes);
    let capped = false;
    if (col >= max) {
      // No free column left: the dot goes to an overflow column right of the lanes (never on a line), reserves
      // nothing and its parents become stubs.
      col = max;
      capped = true;
    }

    const drawn = c.parents.filter((p) => known.has(p) || opts.openEnded);
    let stub = drawn.length < c.parents.length || (capped && c.parents.length > 0);
    const branchOut: number[] = [];
    if (!capped) {
      drawn.forEach((p, k) => {
        const existing = lanes.indexOf(p);
        // The first parent always continues the dot's own column, even when another line already heads to it: the
        // two lines meet at the parent (a side line rejoins the main line where it forked).
        if (k === 0 && lanes[col] == null) {
          lanes[col] = p;
          branchOut.push(col);
        } else if (existing >= 0) branchOut.push(existing);
        else {
          const f = firstFree(lanes);
          if (f < max) {
            lanes[f] = p;
            branchOut.push(f);
          } else stub = true;
        }
      });
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    width = Math.max(width, before.length, lanes.length, col + 1);
    rows.push({ col, through, mergeIn, branchOut, stub, capped });
  }
  return { rows, width: Math.min(width, max) + (rows.some((r) => r.capped) ? 1 : 0) };
}

/** Lane colours: theme tokens (CSS custom properties), so every theme recolours the graph. */
export const LANE_COLORS = [
  "var(--color-accent)",
  "var(--color-emerald-400)",
  "var(--color-amber-400)",
  "var(--color-orange-300)",
  "var(--color-sky-400)",
] as const;
export const laneColor = (col: number) => LANE_COLORS[col % LANE_COLORS.length];
