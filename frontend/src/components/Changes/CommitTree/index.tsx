import type { MouseEvent } from "react";
import type { GitStatusOut } from "../../../api/gitTypes";
import { gitStore, useCommitFilters, useCommitSelection, type CommitSelection } from "../../../stores/gitStore";
import { errorText, useGitCommits } from "../useGit";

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

export const selectionSummary = (sel: CommitSelection): string =>
  sel.kind === "commit" ? "1 commit selected" : sel.kind === "range" ? "A range of commits selected" : "No commit selected";

/**
 * PLACEHOLDER (Task 5 replaces the body with the git-graph lanes, keyboard listbox and filter box): a plain list of
 * the current branch's commits. Click selects one commit, shift-click selects a range from the selected commit.
 */
export default function CommitTree({ instanceId, status }: CommitTreeProps) {
  const filters = useCommitFilters(instanceId);
  const selection = useCommitSelection(instanceId);
  const commits = useGitCommits(instanceId, filters);
  const items = commits.data?.pages.flatMap((p) => p.items) ?? [];

  const isSelected = (sha: string) =>
    selection.kind === "commit" ? selection.sha === sha : selection.kind === "range" ? selection.anchor === sha || selection.head === sha : false;
  const onClick = (e: MouseEvent, sha: string) => {
    if (e.shiftKey) gitStore.extendTo(instanceId, sha);
    else gitStore.selectCommit(instanceId, sha);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-xs">
        <span className="truncate text-muted">
          {status.detached ? "Detached HEAD" : <>Branch <span className="font-mono text-ink">{status.branch ?? "?"}</span></>}
        </span>
        <span className="ml-auto text-muted">{selectionSummary(selection)}</span>
        <button
          onClick={() => gitStore.clearSelection(instanceId)}
          disabled={selection.kind === "none"}
          className="rounded px-1.5 text-muted hover:bg-line hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
        >
          Clear
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {commits.isLoading ? (
          <p role="status" className="p-3 text-xs text-muted">Loading commits…</p>
        ) : commits.error ? (
          <p role="alert" className="p-3 text-xs text-red-400">Could not read the history: {errorText(commits.error)}</p>
        ) : items.length === 0 ? (
          <p className="p-3 text-xs text-muted">No commits.</p>
        ) : (
          <ul aria-label="Commits" className="flex flex-col">
            {items.map((c) => (
              <li key={c.sha}>
                <button
                  onClick={(e) => onClick(e, c.sha)}
                  aria-pressed={isSelected(c.sha)}
                  title={[c.subject, c.body_first_line].filter(Boolean).join("\n")}
                  className={`flex w-full items-baseline gap-2 px-3 py-1 text-left text-xs hover:bg-line ${isSelected(c.sha) ? "bg-accent/25" : ""} ${c.touches_folder === false ? "opacity-50" : ""}`}
                >
                  <span className="font-mono text-muted">{c.short}</span>
                  <span className="min-w-0 flex-1 truncate text-ink">{c.subject}</span>
                  <span className="shrink-0 text-[11px] text-muted">{c.author}</span>
                </button>
              </li>
            ))}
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
