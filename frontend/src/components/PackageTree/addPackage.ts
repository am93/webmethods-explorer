import { selectionStore } from "../../stores/selectionStore";

/** Puts the package itself on the graph (package level). The graph then shows the packages it depends on
 * and the packages that depend on it - not one box per asset. */
export function addPackageToGraph(pkg: string): string {
  selectionStore.requestAddToGraph([`pkg:${pkg}`]);
  return `${pkg}: added to the graph with the packages it depends on and the packages that depend on it.`;
}
