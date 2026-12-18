import { inventoryApi } from "../../api/inventoryApi";
import { MAX_NODES } from "../../stores/graphStore";
import { selectionStore } from "../../stores/selectionStore";

/** Adds the scanned assets of one package to the graph (up to the graph's node limit); returns a status message. */
export async function addPackageToGraph(instanceId: string, pkg: string): Promise<string> {
  const page = await inventoryApi.packageAssets(instanceId, pkg, MAX_NODES);
  if (!page.items.length) return `${pkg}: no scanned assets to add yet.`;
  selectionStore.requestAddToGraph(page.items.map((a) => a.id));
  return page.total > page.items.length
    ? `${pkg}: added the first ${page.items.length} of ${page.total} assets (graph limit is ${MAX_NODES}). Use search or the tree to add the rest.`
    : `${pkg}: added ${page.items.length} assets to the graph.`;
}
