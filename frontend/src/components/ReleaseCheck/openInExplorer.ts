import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { inventoryApi } from "../../api/inventoryApi";
import { inventoryKeys } from "../../hooks/useInventory";
import { selectionStore } from "../../stores/selectionStore";
import { viewStore } from "./viewStore";

/**
 * Select an entity in the explorer (used by the Release check and Changes views): switch to the explorer, show its
 * details at once, then expand the tree to it once its path is known.
 */
export function useOpenInExplorer() {
  const qc = useQueryClient();
  // Stable (per query client), so components that take it as a prop or memo dependency are not re-rendered.
  return useCallback((assetId: string) => {
    viewStore.set("explorer");
    selectionStore.focusAsset(assetId);
    void qc
      .fetchQuery({ queryKey: inventoryKeys.asset(assetId), queryFn: () => inventoryApi.asset(assetId) })
      .then((a) => selectionStore.requestReveal({
        assetId: a.id, packageName: a.package_name, namespacePath: a.namespace_path, assetType: a.asset_type,
      }))
      .catch(() => undefined); // unknown asset: it stays selected (details show the error)
  }, [qc]);
}
