import { useEffect, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Group, Panel, Separator } from "react-resizable-panels";
import { GitBranch } from "lucide-react";
import { ApiError } from "../../api/http";
import { isMockGit } from "../../api/gitApi";
import type { GitStatusOut } from "../../api/gitTypes";
import { useCommitSelection } from "../../stores/gitStore";
import { useSelection } from "../../stores/selectionStore";
import { dialogStore } from "../Instances/dialogStore";
import ChangesGraph from "./ChangesGraph";
import CommitTree from "./CommitTree";
import { errorText, gitKeys, useGitStatus } from "./useGit";
import { useAppView } from "../ReleaseCheck/viewStore";

/** Instance id used by `?mockGit=1` when no instance is selected (the mock ignores it). */
const MOCK_IID = "inst-1";

function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <GitBranch size={20} className="text-muted" aria-hidden />
      <p className="text-sm text-ink">{title}</p>
      {children && <div className="max-w-md text-xs text-muted">{children}</div>}
    </div>
  );
}

/** Why the instance has no Changes view (null = it has one). */
function noRepoText(s: GitStatusOut): { title: string; hint: string } | null {
  if (s.is_repo) return null;
  switch (s.error) {
    case "not_folder_instance":
      return { title: "Changes need an instance scanned from a folder", hint: "This instance is not scanned from a folder, so it has no git history." };
    case "unsupported_repo":
      return { title: "This git repository cannot be read", hint: s.message ?? "The repository uses a format this app does not support." };
    default:
      return { title: "The scanned folder is not in a git repository", hint: "Changes show what commits changed; scan a folder inside a git repository to use them." };
  }
}

/** The tab once the repository and a scan exist: commit history left, changes of the selection right. */
function ChangesSplit({ instanceId, status }: { instanceId: string; status: GitStatusOut }) {
  const selection = useCommitSelection(instanceId);
  return (
    <Group orientation="horizontal" className="h-full">
      <Panel defaultSize="34%" minSize="20%" className="flex flex-col bg-panel">
        <div className="flex h-9 items-center border-b border-line px-3 text-xs font-medium uppercase tracking-wider text-muted">Commits</div>
        <div className="min-h-0 flex-1">
          <CommitTree key={instanceId} instanceId={instanceId} status={status} />
        </div>
      </Panel>
      <Separator className="w-px bg-line transition-colors hover:bg-accent data-[separator=active]:bg-accent" />
      <Panel minSize="30%" className="flex flex-col">
        <div className="flex h-9 items-center border-b border-line px-3 text-xs font-medium uppercase tracking-wider text-muted">Changed packages</div>
        <div className="min-h-0 flex-1">
          <ChangesGraph key={instanceId} instanceId={instanceId} selection={selection} status={status} />
        </div>
      </Panel>
    </Group>
  );
}

/**
 * The view stays mounted while hidden; HEAD can move meanwhile (commit, checkout), so status and history are
 * refetched each time it is shown again (not on its first showing: the queries just started then).
 */
function useRefetchOnShow(instanceId: string | null) {
  const qc = useQueryClient();
  const shown = useAppView() === "changes";
  const wasShown = useRef(shown);
  useEffect(() => {
    const again = shown && !wasShown.current;
    wasShown.current = shown;
    if (again && instanceId) gitKeys.live(instanceId).forEach((queryKey) => void qc.invalidateQueries({ queryKey }));
  }, [shown, instanceId, qc]);
}

/** The "Changes" view: which packages and entities a commit or a range of commits of the current branch changed. */
export default function ChangesView() {
  const storeInstance = useSelection((s) => s.instanceId);
  const instanceId = storeInstance ?? (isMockGit() ? MOCK_IID : null);
  const status = useGitStatus(instanceId);
  useRefetchOnShow(instanceId);

  if (!instanceId) return <Empty title="Select an instance in the explorer first." />;
  if (status.isLoading) return <Empty title="Reading the git repository…" />;
  if (status.error) {
    const gone = status.error instanceof ApiError && status.error.status === 404;
    return <Empty title={gone ? "The instance no longer exists." : "Could not read the git status."}>{gone ? null : errorText(status.error)}</Empty>;
  }
  const s = status.data;
  if (!s) return null;
  const noRepo = noRepoText(s);
  if (noRepo) return <Empty title={noRepo.title}>{noRepo.hint}</Empty>;
  if (!s.last_scan) {
    return (
      <Empty title="This instance has not been scanned yet">
        <p>Changed files are mapped to the packages and entities of the last scan. Run a scan first.</p>
        <button onClick={() => dialogStore.open("scans")} className="mt-2 rounded border border-line px-2 py-0.5 text-xs text-ink hover:bg-line">
          Open scans
        </button>
      </Empty>
    );
  }
  return <ChangesSplit instanceId={instanceId} status={s} />;
}
