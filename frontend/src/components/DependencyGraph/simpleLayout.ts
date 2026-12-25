import type { GraphNode } from "../../api/graphTypes";
import { gridLayout, type Point } from "../ReleaseCheck/graphLayout";
import { nodeSize, type Size } from "./layout";

/** Layout without ELK (large graphs and when ELK fails): a grid, each package followed by its assets. */
export function simpleGraphLayout(nodes: GraphNode[], sizes: Record<string, Size> = {}): Record<string, Point> {
  const key = (n: GraphNode) => `${n.package}\0${n.kind === "package" ? 0 : 1}\0${n.id}`;
  // Code-unit order: localeCompare ignores the \0 separators. Ids are unique, so there are no ties.
  const sorted = [...nodes].sort((a, b) => (key(a) < key(b) ? -1 : 1));
  return gridLayout(sorted.map((n) => ({ id: n.id, size: nodeSize(n, sizes) })), { x: 0, y: 0 });
}
