import { ApiError } from "../../../api/http";
import type { ChangesOut, GitStatusOut } from "../../../api/gitTypes";
import type { CommitSelection } from "../../../stores/gitStore";
import { errorText, useGitChanges } from "../useGit";

/**
 * Props of the changes pane (right side of the Changes view). Stable interface: the pane fetches the change graph
 * of the selection itself (`useGitChanges(instanceId, selection)`; no request while nothing is selected) and owns
 * the loading, error and "nothing changed" states, the warnings and the graph.
 */
export interface ChangesGraphProps {
  instanceId: string;
  selection: CommitSelection;
  /** Status of the repository (`is_repo` is true and `last_scan` is set here). */
  status: GitStatusOut;
}

/** What the response body shows; Task 6 replaces it with the graph. */
export interface ChangesBodyProps {
  changes: ChangesOut;
}

/** PLACEHOLDER (Task 6 replaces it with the React Flow graph, legend, list and banner): a plain summary. */
function ChangesBody({ changes }: ChangesBodyProps) {
  const t = changes.totals;
  return (
    <div className="flex flex-col gap-2 p-3 text-xs">
      <p role="status" className="text-ink">
        {t.packages} packages, {t.entities} entities, {t.files} files changed
        {changes.outside.count > 0 && <>; {changes.outside.count} files outside packages</>}
      </p>
      <p className="text-[11px] text-muted">Dependencies are taken from the last scan, not from the selected commit.</p>
      {changes.warnings.length > 0 && (
        <ul aria-label="Warnings" className="flex flex-col gap-0.5 rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-[11px] text-amber-300">
          {changes.warnings.map((w) => <li key={w.code}>{w.message}</li>)}
        </ul>
      )}
      <ul aria-label="Changed packages" className="flex flex-col gap-0.5">
        {changes.packages.map((p) => (
          <li key={p.id}>
            <span className="font-medium text-ink">{p.name}</span> <span className="text-muted">({p.state}, {p.change_count})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Message for a failed change request: 422 = the selection cannot be compared, 409 = the repository went away. */
export function changesErrorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 422) return `This selection cannot be compared: ${e.detail}`;
  if (e instanceof ApiError && e.status === 409) return `The repository cannot be read: ${e.detail}`;
  return `Could not load the changes: ${errorText(e)}`;
}

export default function ChangesGraph({ instanceId, selection }: ChangesGraphProps) {
  const changes = useGitChanges(instanceId, selection);
  if (selection.kind === "none") {
    return (
      <p className="p-4 text-sm text-muted">
        Select a commit in the history to see which packages and entities it changed. Shift-click a second commit to
        select a range.
      </p>
    );
  }
  if (changes.isLoading) return <p role="status" className="p-3 text-xs text-muted">Comparing…</p>;
  if (changes.error) return <p role="alert" className="p-3 text-xs text-red-400">{changesErrorText(changes.error)}</p>;
  if (!changes.data) return null;
  return <ChangesBody changes={changes.data} />;
}
