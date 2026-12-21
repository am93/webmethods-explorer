import { useMutation, useQueryClient } from "@tanstack/react-query";
import { instancesApi } from "../api/instancesApi";
import type { InstanceIn } from "../api/managementTypes";
import { inventoryKeys } from "./useInventory";

/** Instance list is shared with the inventory browser (same query key). An edited instance may point at another
 * folder, so the Changes view (git status, history, changes) is refetched too. */
function useRefreshInstances() {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: inventoryKeys.instances }),
    qc.invalidateQueries({ queryKey: ["git"] }),
  ]);
}

export function useSaveInstance() {
  const refresh = useRefreshInstances();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: InstanceIn }) =>
      id ? instancesApi.update(id, body) : instancesApi.create(body),
    onSuccess: refresh,
  });
}

export function useDeleteInstance() {
  const refresh = useRefreshInstances();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => instancesApi.remove(id),
    onSuccess: () => {
      void refresh();
      void qc.invalidateQueries({ queryKey: ["inv"] });
      void qc.invalidateQueries({ queryKey: ["scans"] });
    },
  });
}

export function useDiagnostics() {
  return useMutation({ mutationFn: (id: string) => instancesApi.diagnostics(id) });
}

export function useTestInstance() {
  return useMutation({ mutationFn: (id: string) => instancesApi.test(id) });
}
