import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { releaseApi } from "../../api/releaseApi";
import type { PoolOut } from "../../api/releaseTypes";

export const releaseKeys = {
  pool: (iid: string) => ["release", "pool", iid] as const,
  checks: (iid: string) => ["release", "check", iid] as const,
  check: (iid: string, ticket: string) => ["release", "check", iid, ticket] as const,
};

export const usePool = (iid: string | null) =>
  useQuery({ queryKey: releaseKeys.pool(iid ?? ""), queryFn: () => releaseApi.getPool(iid!), enabled: !!iid });

/** A blank ticket is never sent (the query is disabled). 4xx answers are shown at once, not retried. */
export const useReleaseCheck = (iid: string | null, ticket: string | null) =>
  useQuery({
    queryKey: releaseKeys.check(iid ?? "", ticket ?? ""),
    queryFn: () => releaseApi.check(iid!, ticket!),
    enabled: !!iid && !!ticket,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false, // a heavy check: only on Check, after a pool edit or a finished scan
  });

/** A pool edit; it names its instance so an answer arriving after an instance switch updates the right cache. */
export type PoolChange = { iid: string } & (
  { op: "add"; tickets: string[] } | { op: "replace"; tickets: string[] } | { op: "remove"; ticket: string });

/** Pool edits: the answer (or a refetch after DELETE) refreshes the pool; results computed on the old pool go stale. */
export function usePoolMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (c: PoolChange): Promise<PoolOut | undefined> => {
      if (c.op === "add") return releaseApi.addToPool(c.iid, c.tickets);
      if (c.op === "replace") return releaseApi.replacePool(c.iid, c.tickets);
      await releaseApi.removeFromPool(c.iid, c.ticket);
      return undefined;
    },
    onSuccess: async (data, { iid }) => {
      if (data) qc.setQueryData(releaseKeys.pool(iid), data);
      else await qc.invalidateQueries({ queryKey: releaseKeys.pool(iid) });
      await qc.invalidateQueries({ queryKey: releaseKeys.checks(iid) });
    },
  });
}
