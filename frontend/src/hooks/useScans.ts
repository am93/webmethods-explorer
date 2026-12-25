import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { scansApi } from "../api/scansApi";
import type { ScanKind, ScanOut } from "../api/managementTypes";
import { scanStore } from "../stores/scanStore";

export const POLL_MS = 1500;

export const isActive = (s: ScanOut | undefined | null) => !!s && (s.status === "queued" || s.status === "running");

/** Poll only while the scan is queued/running. */
export const scanPollInterval = (s: ScanOut | undefined): number | false => (isActive(s) ? POLL_MS : false);

export const scanKeys = {
  all: ["scans"] as const,
  list: (iid: string | null, limit: number, offset: number) => ["scans", "list", iid, limit, offset] as const,
  one: (id: string) => ["scans", "one", id] as const,
  errors: (id: string, offset: number) => ["scans", "errors", id, offset] as const,
};

export const useScans = (
  iid: string | null,
  opts: { limit?: number; offset?: number; pollMs?: number; idleMs?: number } = {},
) => {
  const { limit = 25, offset = 0, pollMs, idleMs = false } = opts;
  return useQuery({
    queryKey: scanKeys.list(iid, limit, offset),
    queryFn: () => scansApi.list(iid, limit, offset),
    enabled: !!iid,
    refetchInterval: pollMs
      ? (q) => (q.state.data?.items?.some(isActive) ? pollMs : idleMs)
      : false,
  });
};

/** After a scan ends, inventory views must refetch (packages, tree, search, ..., the Changes view: its entities,
 * edges and "last scan" come from the scan, the release check, and the dependency graph).
 * `latestOf`: set (to the instance id, once loaded) when `scan` is that instance's latest one, so that a new id which is
 * already finished counts too: that scan started and ended between two polls (scheduled, or another tab). */
export function useInvalidateOnFinish(scan: ScanOut | undefined, latestOf?: string) {
  const qc = useQueryClient();
  const prev = useRef<Record<string, { id: string; active: boolean }>>({});
  useEffect(() => {
    if (!scan && !latestOf) return;
    const iid = scan?.instance_id ?? latestOf ?? "";
    const active = isActive(scan);
    const was = prev.current[iid];
    prev.current[iid] = { id: scan?.id ?? "", active };
    if (scan && !active && was && (was.id === scan.id ? was.active : latestOf)) {
      void qc.invalidateQueries({ queryKey: ["inv"] });
      void qc.invalidateQueries({ queryKey: scanKeys.all });
      void qc.invalidateQueries({ queryKey: ["git"] });
      void qc.invalidateQueries({ queryKey: ["release"] });
      scanStore.finished(scan.instance_id);
    }
  }, [scan, latestOf, qc]);
}

export function useScan(id: string | null) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: scanKeys.one(id ?? ""),
    queryFn: () => scansApi.get(id!),
    enabled: !!id,
    refetchInterval: (query) => scanPollInterval(query.state.data),
  });
  useInvalidateOnFinish(q.data);
  // Keep the history table in step while polling.
  const status = q.data?.status;
  const progressKey = q.data?.progress ? `${q.data.progress.packages_done}` : "";
  useEffect(() => {
    if (status) void qc.invalidateQueries({ queryKey: ["scans", "list"] });
  }, [status, progressKey, qc]);
  return q;
}

export const useScanErrors = (id: string | null, offset: number) =>
  useQuery({ queryKey: scanKeys.errors(id ?? "", offset), queryFn: () => scansApi.errors(id!, 20, offset), enabled: !!id });

export function useStartScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { instanceId: string; kind: ScanKind; pkg?: string }) => scansApi.start(v.instanceId, v.kind, v.pkg),
    onSettled: () => qc.invalidateQueries({ queryKey: scanKeys.all }),
  });
}

export function useCancelScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => scansApi.cancel(id),
    onSettled: () => qc.invalidateQueries({ queryKey: scanKeys.all }),
  });
}
