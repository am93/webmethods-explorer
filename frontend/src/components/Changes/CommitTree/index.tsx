import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { FolderX, Info } from "lucide-react";
import type { CommitOut, GitStatusOut } from "../../../api/gitTypes";
import { gitStore, orderRange, useCommitFilters, useCommitSelection } from "../../../stores/gitStore";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../../api/http";
import { errorText, gitKeys, useGitCommits } from "../useGit";
import { computeLanes, laneColor, type LaneRow } from "./lanes";
import { rangeCount, relativeDate, selectedShas, selectionSummary } from "./selection";

export { selectionSummary } from "./selection";

/**
 * Props of the commit history panel (left side of the Changes view). Stable interface: the panel reads the history
 * itself (`useGitCommits` with the filters of `gitStore`) and writes the selection to `gitStore`
 * (`selectCommit` on click, `extendTo` on shift-click, `clearSelection`, `setFilters`).
 */
export interface CommitTreeProps {
  instanceId: string;
  /** Status of the repository (`is_repo` is true here): branch, head, shallow/partial flags. */
  status: GitStatusOut;
}

/** Row height in px: the lane SVGs of consecutive rows join into continuous lines. */
const ROW_H = 26;
const LANE_W = 12;
const DEBOUNCE_MS = 250;

export const SELECTION_HELP =
  "Click: one commit, compared with its first parent. Shift-click or Shift+arrow keys: a range. A range includes the " +
  "changes of both selected commits and everything between them (the net change from the parent of the older " +
  "commit to the newer commit).";

const x = (col: number) => LANE_W / 2 + col * LANE_W;

/** The lane column of one row: lines from the row above into the dot, the dot, lines on to its parents. */
function LaneCell({ row, width, merge, selected }: { row: LaneRow; width: number; merge: boolean; selected: boolean }) {
  const mid = ROW_H / 2;
  const cx = x(row.col);
  const curve = (x1: number, y1: number, x2: number, y2: number) =>
    x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
  return (
    <svg width={Math.max(1, width) * LANE_W} height={ROW_H} className="shrink-0" aria-hidden>
      <g fill="none" strokeWidth={1.5}>
        {row.through.map((i) => <path key={`t${i}`} d={`M${x(i)} 0V${ROW_H}`} style={{ stroke: laneColor(i) }} />)}
        {row.mergeIn.map((i) => <path key={`m${i}`} d={curve(x(i), 0, cx, mid)} style={{ stroke: laneColor(i) }} />)}
        {row.branchOut.map((j) => <path key={`b${j}`} d={curve(cx, mid, x(j), ROW_H)} style={{ stroke: laneColor(j) }} />)}
        {row.stub && <path d={`M${cx} ${mid}V${ROW_H}`} strokeDasharray="2 2" style={{ stroke: laneColor(row.col) }} />}
      </g>
      {row.capped ? (
        // overflow column (too many parallel lines): a hollow diamond, not a dot on a lane
        <path
          d={`M${cx} ${mid - 4}L${cx + 4} ${mid}L${cx} ${mid + 4}L${cx - 4} ${mid}Z`}
          strokeWidth={1.5}
          data-capped=""
          style={{ stroke: "var(--color-muted)", fill: "var(--color-panel)" }}
        />
      ) : (
        <circle
          cx={cx}
          cy={mid}
          r={selected ? 4.5 : 3.5}
          strokeWidth={1.5}
          style={{ stroke: laneColor(row.col), fill: merge ? "var(--color-panel)" : laneColor(row.col) }}
        />
      )}
    </svg>
  );
}

/** Text and author filters, sent to the backend after a short pause in typing. */
function FilterBox({ instanceId }: { instanceId: string }) {
  const stored = useCommitFilters(instanceId);
  const [q, setQ] = useState(stored.q);
  const [author, setAuthor] = useState(stored.author);
  useEffect(() => {
    if (q === stored.q && author === stored.author) return;
    const t = setTimeout(() => gitStore.setFilters(instanceId, { q, author }), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [q, author, stored.q, stored.author, instanceId]);
  const input = "min-w-0 flex-1 rounded border border-control bg-surface px-1.5 py-0.5 text-xs focus:border-accent focus:outline-none";
  return (
    <div className="flex gap-2 border-b border-line px-3 py-1.5">
      <input type="search" aria-label="Filter commits by message or sha" placeholder="Message or sha" value={q} onChange={(e) => setQ(e.target.value)} className={input} />
      <input type="search" aria-label="Filter commits by author" placeholder="Author" value={author} onChange={(e) => setAuthor(e.target.value)} className={`${input} max-w-[40%]`} />
    </div>
  );
}

interface CommitRowProps {
  commit: CommitOut;
  id: string;
  lane: LaneRow;
  laneWidth: number;
  selected: boolean;
  /** "range start" (older end) / "range end" (newer end) / "selected commit"; "" between or unselected. */
  endLabel: string;
  focused: boolean;
  onPick: (sha: string, shift: boolean) => void;
}

/** One commit row (memoised: a selection change re-renders only the rows whose state changed). */
const CommitRow = memo(function CommitRow({ commit: c, id, lane, laneWidth, selected, endLabel, focused, onPick }: CommitRowProps) {
  const outside = c.touches_folder === false;
  const title = [c.subject, c.body_first_line, `${c.short} · ${c.author} · ${c.date ? new Date(c.date).toLocaleString() : "no date"}`,
    outside ? "Does not touch the scanned folder." : ""].filter(Boolean).join("\n");
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      title={title}
      onMouseDown={(e) => e.shiftKey && e.preventDefault()}
      onClick={(e: MouseEvent) => onPick(c.sha, e.shiftKey)}
      style={{ height: ROW_H }}
      className={`flex cursor-pointer items-center gap-2 pr-3 pl-2 text-xs ${
        selected ? (endLabel ? "bg-accent/30 shadow-[inset_3px_0_0_var(--color-accent)]" : "bg-accent/15") : "hover:bg-line"} ${
        focused ? "ring-1 ring-inset ring-accent" : ""}`}
    >
      <LaneCell row={lane} width={laneWidth} merge={c.is_merge} selected={selected} />
      <span className="shrink-0 font-mono text-muted">{c.short}</span>
      <span className={`min-w-0 flex-1 truncate ${outside ? "text-muted" : "text-ink"}`}>
        {c.subject || <em className="text-muted">(no message)</em>}
        {endLabel && <span className="sr-only">, {endLabel}</span>}
      </span>
      {outside && (
        <span className="flex shrink-0 items-center gap-0.5 text-[10px] text-muted">
          <FolderX size={11} aria-hidden />
          <span className="sr-only">Not in the scanned folder</span>
        </span>
      )}
      {c.shallow && <span className="shrink-0 rounded border border-line px-1 text-[10px] text-muted">shallow</span>}
      <span className="w-20 shrink-0 truncate text-[11px] text-muted">{c.author}</span>
      <span className="w-16 shrink-0 text-right text-[11px] text-muted">{relativeDate(c.date)}</span>
    </div>
  );
});

/**
 * Commit history of the current branch as a git graph (lanes from the commits' parents) and an ARIA listbox. Click
 * selects one commit, shift-click a range from the selected one; arrows move the focus, Enter selects, Shift+arrows
 * extend the range. With a filter the rows are not contiguous history, so the lanes are not drawn.
 */
export default function CommitTree({ instanceId, status }: CommitTreeProps) {
  const filters = useCommitFilters(instanceId);
  const selection = useCommitSelection(instanceId);
  const commits = useGitCommits(instanceId, filters);
  const pages = commits.data?.pages;
  const items = useMemo(() => pages?.flatMap((p) => p.items) ?? [], [pages]);
  const filtered = !!(filters.q.trim() || filters.author.trim());
  const layout = useMemo(
    () => computeLanes(items, { flat: filtered, openEnded: !!commits.hasNextPage }),
    [items, filtered, commits.hasNextPage],
  );
  const selected = useMemo(() => selectedShas(items, selection, filtered), [items, selection, filtered]);
  const ends = useMemo((): Map<string, string> => {
    if (selection.kind === "commit") return new Map([[selection.sha, "selected commit"]]);
    if (selection.kind !== "range") return new Map();
    const { older, newer } = orderRange(items.map((c) => c.sha), selection);
    return new Map([[older, "range start (older end)"], [newer, "range end (newer end)"]]);
  }, [items, selection]);
  const truncated = pages?.some((p) => p.truncated) ?? false;
  const warnings = pages?.at(-1)?.warnings ?? [];

  // The focus is a commit (not a position): it stays on its commit when pages load, and drops when a filter hides it.
  const [focusSha, setFocusSha] = useState<string | null>(null);
  const focusIndex = focusSha ? items.findIndex((c) => c.sha === focusSha) : -1;
  const optionId = (sha: string) => `commit-${instanceId}-${sha}`;
  const focusedId = focusIndex >= 0 ? optionId(focusSha!) : undefined;
  /** Scroll the focused row into view only after a keyboard move: a click must not make the list jump. */
  const reveal = useRef(false);
  const pointerDown = useRef(false);
  useEffect(() => {
    if (focusedId && reveal.current) document.getElementById(focusedId)?.scrollIntoView?.({ block: "nearest" });
    reveal.current = false;
  }, [focusedId]);

  const onPick = useCallback((sha: string, shift: boolean) => {
    setFocusSha(sha);
    if (shift) gitStore.extendTo(instanceId, sha);
    else gitStore.selectCommit(instanceId, sha);
  }, [instanceId]);

  /** Keyboard focus lands on the selected commit (the newer end of a range), else on the first row. */
  const onFocus = () => {
    const fromPointer = pointerDown.current;
    pointerDown.current = false;
    if (fromPointer || focusIndex >= 0 || !items.length) return;
    const shas = new Set(items.map((c) => c.sha));
    const pref = selection.kind === "commit" ? selection.sha : selection.kind === "range" ? selection.head : null;
    reveal.current = true;
    setFocusSha(pref && shas.has(pref) ? pref : items[0].sha);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!items.length) return;
    const cur = Math.max(0, focusIndex);
    const move = (i: number) => {
      const next = Math.min(items.length - 1, Math.max(0, i));
      reveal.current = true;
      setFocusSha(items[next].sha);
      if (!e.shiftKey) return;
      if (selection.kind === "none") gitStore.selectCommit(instanceId, items[cur].sha);
      gitStore.extendTo(instanceId, items[next].sha);
    };
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); move(focusIndex < 0 ? 0 : cur + 1); break;
      case "ArrowUp": e.preventDefault(); move(cur - 1); break;
      case "Home": e.preventDefault(); move(0); break;
      case "End": e.preventDefault(); move(items.length - 1); break;
      case "Enter":
      case " ":
        e.preventDefault();
        setFocusSha(items[cur].sha);
        if (e.shiftKey) gitStore.extendTo(instanceId, items[cur].sha);
        else gitStore.selectCommit(instanceId, items[cur].sha);
        break;
    }
  };

  const summary = selectionSummary(selection, rangeCount(items, selection, filtered));

  // A failed later page (e.g. 422: the `after` cursor commit is gone after a rebase) keeps the loaded list and shows
  // an inline error. Reload resets the query: pages and cursors are dropped and the history restarts at page 1.
  const qc = useQueryClient();
  const pageError = !!commits.error && items.length > 0;
  const canRetry = commits.isFetchNextPageError && !(commits.error instanceof ApiError && commits.error.status === 422);
  const reload = () => void qc.resetQueries({ queryKey: gitKeys.commits(instanceId, filters), exact: true });
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-xs">
        <span className="truncate text-muted">
          {status.detached ? "Detached HEAD" : <>Branch <span className="font-mono text-ink">{status.branch ?? "?"}</span></>}
        </span>
        <span className="ml-auto truncate text-muted" aria-live="polite">{summary}</span>
        <span title={SELECTION_HELP} className="text-muted">
          <Info size={12} aria-hidden />
        </span>
        <button
          onClick={() => gitStore.clearSelection(instanceId)}
          disabled={selection.kind === "none"}
          className="rounded px-1.5 text-muted hover:bg-line hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
        >
          Clear
        </button>
      </div>
      <FilterBox instanceId={instanceId} />
      <div className="min-h-0 flex-1 overflow-auto">
        {commits.isLoading ? (
          <p role="status" className="p-3 text-xs text-muted">Loading commits…</p>
        ) : commits.error && items.length === 0 ? (
          <p role="alert" className="p-3 text-xs text-red-400">Could not read the history: {errorText(commits.error)}</p>
        ) : items.length === 0 ? (
          <p className="p-3 text-xs text-muted">{filtered ? "No commits match the filter." : "No commits."}</p>
        ) : (
          <>
            {filtered && <p className="px-3 py-1 text-[11px] text-muted">Filtered: the graph lines are hidden.</p>}
            <div
              role="listbox"
              aria-label="Commits"
              aria-multiselectable={selection.kind === "range" || undefined}
              aria-activedescendant={focusedId}
              aria-describedby={`commit-help-${instanceId}`}
              tabIndex={0}
              onKeyDown={onKeyDown}
              onPointerDown={() => { pointerDown.current = true; }}
              onPointerUp={() => { pointerDown.current = false; }}
              onPointerCancel={() => { pointerDown.current = false; }}
              onBlur={() => { pointerDown.current = false; }}
              onFocus={onFocus}
              className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              {items.map((c, i) => (
                <CommitRow
                  key={c.sha}
                  commit={c}
                  id={optionId(c.sha)}
                  lane={layout.rows[i]}
                  laneWidth={layout.width}
                  selected={selected.has(c.sha)}
                  endLabel={ends.get(c.sha) ?? ""}
                  focused={i === focusIndex}
                  onPick={onPick}
                />
              ))}
            </div>
            <p id={`commit-help-${instanceId}`} className="sr-only">{SELECTION_HELP}</p>
          </>
        )}
        {(truncated || warnings.length > 0) && (
          <ul className="px-3 py-1 text-[11px] text-amber-400">
            {truncated && <li>The history is cut: older commits are not listed.</li>}
            {warnings.map((w, i) => <li key={`${i}-${w.code}`}>{w.message}</li>)}
          </ul>
        )}
        {pageError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-1.5 text-xs text-red-400">
            <span className="min-w-0 flex-1">Could not load more commits: {errorText(commits.error)}</span>
            {canRetry && (
              <button onClick={() => void commits.fetchNextPage()} className="rounded border border-line px-2 py-0.5 text-ink hover:bg-line">
                Retry
              </button>
            )}
            <button onClick={reload} className="rounded border border-line px-2 py-0.5 text-ink hover:bg-line">Reload</button>
          </div>
        )}
        {commits.hasNextPage && !pageError && (
          <button
            onClick={() => void commits.fetchNextPage()}
            disabled={commits.isFetchingNextPage}
            className="m-2 rounded border border-line px-2 py-0.5 text-xs hover:bg-line disabled:opacity-40"
          >
            {commits.isFetchingNextPage ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    </div>
  );
}
