import ELK from "elkjs/lib/elk.bundled.js";
import type { GraphEdge, GraphNode } from "../../api/graphTypes";

export type LayoutDirection = "RIGHT" | "DOWN";
export const NODE_W = 190;
export const NODE_H = 48;
export const PKG_H = 64;

const elk = new ELK();

export type Size = { width: number; height: number };
export const defaultSize = (n: GraphNode): Size => ({ width: NODE_W, height: n.kind === "package" ? PKG_H : NODE_H });
export const nodeSize = (n: GraphNode, sizes: Record<string, Size> = {}): Size => sizes[n.id] ?? defaultSize(n);

/** Async layered layout. Cycles are handled by ELK's cycle breaking; unknown edge endpoints are skipped. */
export async function layoutGraph(
  nodes: GraphNode[], edges: GraphEdge[], direction: LayoutDirection, sizes: Record<string, Size> = {},
): Promise<Record<string, { x: number; y: number }>> {
  if (nodes.length === 0) return {};
  const ids = new Set(nodes.map((n) => n.id));
  const res = await elk.layout({
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.layered.cycleBreaking.strategy": "GREEDY",
      "elk.layered.spacing.nodeNodeBetweenLayers": "80",
      "elk.spacing.nodeNode": "30",
      "elk.layered.spacing.edgeNodeBetweenLayers": "30",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.separateConnectedComponents": "true",
      "elk.spacing.componentComponent": "70",
    },
    children: nodes.map((n) => ({ id: n.id, ...nodeSize(n, sizes) })),
    edges: edges
      .filter((e) => ids.has(e.source) && ids.has(e.target) && e.source !== e.target)
      .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  });
  const out: Record<string, { x: number; y: number }> = {};
  for (const c of res.children ?? []) out[c.id] = { x: c.x ?? 0, y: c.y ?? 0 };
  return out;
}
