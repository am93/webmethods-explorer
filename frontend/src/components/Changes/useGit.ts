import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ApiError } from "../../api/http";
import { gitApi } from "../../api/gitApi";
import type { CommitPageOut } from "../../api/gitTypes";
import { toChangesQuery, type CommitFilters, type CommitSelection } from "../../stores/gitStore";

/** Commits per page of the history list. */
export const COMMIT_PAGE_SIZE = 200;

export const gitKeys = {
  all: (iid: string) => ["git", iid] as const,
  status: (iid: string) => ["git", iid, "status"] as const,
  commits: (iid: string, f: CommitFilters) => ["git", iid, "commits", f.q.trim(), f.author.trim()] as const,
  /** Both ends sorted: the backend answers a range the same in either order, so a swapped range shares the entry. */
  changes: (iid: string, from: string | null, to: string) =>
    ["git", iid, "changes", ...(from && from !== to ? [from, to].sort() : ["", to])] as const,
  /** What can move without a scan (HEAD, branch, new commits): refetched when the Changes view is shown again. */
  live: (iid: string) => [gitKeys.status(iid), ["git", iid, "commits"] as const] as const,
};

/** 4xx answers (409 = no repo / not a folder instance, 422 = bad selection) are shown at once, never retried. */
const retry = (n: number, e: unknown) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 1;

export const useGitStatus = (iid: string | null) =>
  useQuery({ queryKey: gitKeys.status(iid ?? ""), queryFn: () => gitApi.status(iid!), enabled: !!iid, retry });

/**
 * The history, page by page ("Load more" = `fetchNextPage`). `enabled` false e.g. while the status says no repo.
 * Next pages use the `after` cursor (sha of the last loaded commit), so commits added on top meanwhile do not shift
 * the pages into duplicates.
 */
export const useGitCommits = (iid: string | null, filters: CommitFilters, enabled = true) =>
  useInfiniteQuery({
    queryKey: gitKeys.commits(iid ?? "", filters),
    queryFn: ({ pageParam }) =>
      gitApi.commits(iid!, {
        limit: COMMIT_PAGE_SIZE, offset: 0, ...(pageParam ? { after: pageParam } : {}), q: filters.q.trim(), author: filters.author.trim(),
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last: CommitPageOut) => (last.has_more && last.items.length ? last.items[last.items.length - 1].sha : undefined),
    enabled: !!iid && enabled,
    retry,
  });

/** The change graph of a selection; disabled (no request) when nothing is selected. */
export function useGitChanges(iid: string | null, selection: CommitSelection) {
  const q = toChangesQuery(selection);
  return useQuery({
    queryKey: gitKeys.changes(iid ?? "", q?.from ?? null, q?.to ?? ""),
    queryFn: () => gitApi.changes(iid!, q!),
    enabled: !!iid && !!q,
    retry,
    refetchOnWindowFocus: false,
  });
}

/** Text of an API error ("detail" of the server). */
export const errorText = (e: unknown) => (e instanceof ApiError ? e.detail : e instanceof Error ? e.message : String(e));
