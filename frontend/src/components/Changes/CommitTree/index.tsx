import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Info } from "lucide-react";
import type { CommitOut, GitStatusOut } from "../../../api/gitTypes";
import { gitStore, useCommitFilters, useCommitSelection } from "../../../stores/gitStore";
import { errorText, useGitCommits } from "../useGit";
import { computeLanes, laneColor, type LaneRow } from "./lanes";
import { relativeDate, selectedShas, selectionSummary } from "./selection";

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
      <circle
        cx={cx}
        cy={mid}
        r={selected ? 4.5 : 3.5}
        strokeWidth={1.5}
        style={{ stroke: laneColor(row.col), fill: merge ? "var(--color-panel)" : laneColor(row.col) }}
      />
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
  const truncated = pages?.some((p) => p.truncated) ?? false;
  const warnings = pages?.at(-1)?.warnings ?? [];

  const [focus, setFocus] = useState(-1);
  const focusIndex = Math.min(focus, items.length - 1);
  const optionId = (i: number) => `commit-${instanceId}-${items[i]?.sha}`;
  const focusedId = focusIndex >= 0 ? optionId(focusIndex) : undefined;
  useEffect(() => {
    if (focusedId) document.getElementById(focusedId)?.scrollIntoView?.({ block: "nearest" });
  }, [focusedId]);

  const onClick = (e: MouseEvent, i: number) => {
    setFocus(i);
    if (e.shiftKey) gitStore.extendTo(instanceId, items[i].sha);
    else gitStore.selectCommit(instanceId, items[i].sha);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!items.length) return;
    const cur = Math.max(0, focusIndex);
    const move = (i: number) => {
      const next = Math.min(items.length - 1, Math.max(0, i));
      setFocus(next);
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
        if (e.shiftKey) gitStore.extendTo(instanceId, items[cur].sha);
        else gitStore.selectCommit(instanceId, items[cur].sha);
        break;
    }
  };

  const summary = selectionSummary(selection, selection.kind === "range" ? selected.size : undefined);

  const row = (c: CommitOut, i: number) => {
    const isSel = selected.has(c.sha);
    const isEnd = selection.kind === "commit" ? selection.sha === c.sha : selection.kind === "range" && (selection.anchor === c.sha || selection.head === c.sha);
    const title = [c.subject, c.body_first_line, `${c.short} · ${c.author} · ${c.date ? new Date(c.date).toLocaleString() : "no date"}`,
      c.touches_folder === false ? "Does not touch the scanned folder." : ""].filter(Boolean).join("\n");
    return (
      <div
        key={c.sha}
        id={optionId(i)}
        role="option"
        aria-selected={isSel}
        title={title}
        onMouseDown={(e) => e.shiftKey && e.preventDefault()}
        onClick={(e) => onClick(e, i)}
        style={{ height: ROW_H }}
        className={`flex cursor-pointer items-center gap-2 pr-3 pl-2 text-xs ${isSel ? (isEnd ? "bg-accent/30" : "bg-accent/15") : "hover:bg-line"} ${
          i === focusIndex ? "ring-1 ring-inset ring-accent" : ""} ${c.touches_folder === false ? "opacity-50" : ""}`}
      >
        <LaneCell row={layout.rows[i]} width={layout.width} merge={c.is_merge} selected={isSel} />
        <span className="shrink-0 font-mono text-muted">{c.short}</span>
        <span className="min-w-0 flex-1 truncate text-ink">{c.subject || <em className="text-muted">(no message)</em>}</span>
        {c.shallow && <span className="shrink-0 rounded border border-line px-1 text-[10px] text-muted">shallow</span>}
        <span className="w-20 shrink-0 truncate text-[11px] text-muted">{c.author}</span>
        <span className="w-16 shrink-0 text-right text-[11px] text-muted">{relativeDate(c.date)}</span>
      </div>
    );
  };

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
        ) : commits.error ? (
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
              onFocus={() => focus < 0 && setFocus(0)}
              className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              {items.map(row)}
            </div>
            <p id={`commit-help-${instanceId}`} className="sr-only">{SELECTION_HELP}</p>
          </>
        )}
        {(truncated || warnings.length > 0) && (
          <ul className="px-3 py-1 text-[11px] text-amber-400">
            {truncated && <li>The history is cut: older commits are not listed.</li>}
            {warnings.map((w) => <li key={w.code}>{w.message}</li>)}
          </ul>
        )}
        {commits.hasNextPage && (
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
