import ELK from "elkjs/lib/elk.bundled.js";
import type { FindingKind, ReleaseGEdge, ReleaseGNode } from "../../api/releaseTypes";
import { MAX_W, MIN_W, textWidth } from "../DependencyGraph/textFit";
import type { Tokens } from "../../theme/themes";

/** Pure helpers of the release graph: node sizes, aggregated edges and the layout. */

export const NODE_H = 66;
/** Pool tickets shown on a node; the rest is summarised as "+n". */
export const MAX_CHIPS = 3;
const MAX_NODE_W = Math.min(MAX_W, 320);
const GAP_X = 40;
const GAP_Y = 30;
/** Space between the layered (connected) block and the grid of packages without edges. */
const BLOCK_GAP = 70;

export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
export type EdgeFamily = "depends_on" | "used_by";

export const edgeFamily = (k: FindingKind): EdgeFamily | null =>
  k.startsWith("depends_on") ? "depends_on" : k.startsWith("used_by") ? "used_by" : null;

/** Chips of a node: the first MAX_CHIPS pool tickets and how many are hidden. */
export function chipsOf(tickets: string[]): { shown: string[]; more: number } {
  return { shown: tickets.slice(0, MAX_CHIPS), more: Math.max(0, tickets.length - MAX_CHIPS) };
}

/** Width at which the package name (with icon and badge) and the chip row fit, clamped to MIN_W..320. */
export function nodeWidth(n: ReleaseGNode): number {
  const pad = 2 * 10 + 4 + 8; // px-2.5 both sides + 2px borders + safety
  const badge = n.finding_count > 0 ? 6 + 10 + textWidth(String(n.finding_count), 10, 600) : 0;
  const title = pad + 14 + 6 + textWidth(n.package, 12, 500) + badge;
  const { shown, more } = chipsOf(n.pool_tickets);
  const chips = shown.length
    ? pad + shown.reduce((w, t) => w + textWidth(t, 10) + 8 + 4, 0) + (more ? textWidth(`+${more}`, 10) + 8 : 0)
    : pad + textWidth("New ticket only", 10);
  return Math.min(MAX_NODE_W, Math.max(MIN_W, Math.ceil(Math.max(title, chips))));
}

export interface FlowEdgeSpec {
  id: string;
  source: string;
  target: string;
  family: EdgeFamily;
  kinds: FindingKind[];
  count: number;
}

/**
 * Package edges by direction and family: the backend sends one edge per finding kind; kinds of the same family
 * between the same two packages are drawn as one edge (their counts added). `shared_*` kinds, self-loops and edges
 * to unknown nodes draw nothing. Direction is kept as given (source -> target).
 */
export function aggregateEdges(nodes: ReleaseGNode[], edges: ReleaseGEdge[]): FlowEdgeSpec[] {
  const ids = new Set(nodes.map((n) => n.id));
  const out = new Map<string, FlowEdgeSpec>();
  for (const e of edges) {
    const family = edgeFamily(e.kind);
    if (!family || e.source === e.target || !ids.has(e.source) || !ids.has(e.target)) continue;
    const id = `${e.source}|${e.target}|${family}`;
    const prev = out.get(id);
    out.set(id, prev
      ? { ...prev, count: prev.count + e.count, kinds: prev.kinds.includes(e.kind) ? prev.kinds : [...prev.kinds, e.kind] }
      : { id, source: e.source, target: e.target, family, kinds: [e.kind], count: e.count });
  }
  return [...out.values()];
}

/** Edge look by family: "uses" (new ticket -> pool) solid in the accent colour, "used by" (pool -> new) dashed. */
export function edgeLook(family: EdgeFamily, tokens: Tokens): { color: string; dash?: string } {
  return family === "depends_on" ? { color: tokens.accent } : { color: tokens.evInferred, dash: "6 4" };
}

const STATE_ORDER: Record<ReleaseGNode["state"], number> = { match: 0, new: 1, dimmed: 2 };

/**
 * Grid of nodes in row-major order: about sqrt(n) columns (at least enough to be as wide as `minWidth`), each
 * column as wide as its widest node, so nothing overlaps whatever the name lengths.
 */
export function gridLayout(items: { id: string; size: Size }[], origin: Point, minWidth = 0): Record<string, Point> {
  const out: Record<string, Point> = {};
  if (!items.length) return out;
  const avg = items.reduce((w, i) => w + i.size.width, 0) / items.length;
  const cols = Math.min(items.length, Math.max(Math.ceil(Math.sqrt(items.length * 2)), Math.floor((minWidth + GAP_X) / (avg + GAP_X))));
  const colW = Array.from({ length: cols }, (_, c) => Math.max(...items.filter((_, i) => i % cols === c).map((i) => i.size.width)));
  const rows = Math.ceil(items.length / cols);
  const rowH = Array.from({ length: rows }, (_, r) => Math.max(...items.slice(r * cols, r * cols + cols).map((i) => i.size.height)));
  items.forEach((it, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    out[it.id] = {
      x: origin.x + colW.slice(0, c).reduce((a, b) => a + b + GAP_X, 0),
      y: origin.y + rowH.slice(0, r).reduce((a, b) => a + b + GAP_Y, 0),
    };
  });
  return out;
}

const elk = new ELK();

/**
 * Positions of all nodes: packages with edges get an ELK layered layout (left to right, like the explorer graph);
 * every package without an edge (the grayed-out ones and those with only `shared_*` findings) goes into a tidy
 * grid below it, affected first, then new-ticket packages, then the not affected ones, each by name.
 */
export async function layoutReleaseGraph(
  nodes: ReleaseGNode[], edges: FlowEdgeSpec[], sizes: Record<string, Size>,
): Promise<Record<string, Point>> {
  if (!nodes.length) return {};
  const linked = new Set(edges.flatMap((e) => [e.source, e.target]));
  const connected = nodes.filter((n) => linked.has(n.id));
  const loose = nodes
    .filter((n) => !linked.has(n.id))
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.package.localeCompare(b.package));
  const out: Record<string, Point> = {};
  let bottom = 0;
  let right = 0;
  if (connected.length) {
    const res = await elk.layout({
      id: "root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.layered.spacing.nodeNodeBetweenLayers": "110",
        "elk.spacing.nodeNode": "30",
        "elk.spacing.edgeLabel": "8",
        "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
        "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
        "elk.separateConnectedComponents": "true",
        "elk.spacing.componentComponent": "60",
      },
      children: connected.map((n) => ({ id: n.id, ...sizes[n.id] })),
      edges: edges.map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
    });
    for (const c of res.children ?? []) {
      const p = { x: c.x ?? 0, y: c.y ?? 0 };
      out[c.id] = p;
      bottom = Math.max(bottom, p.y + (sizes[c.id]?.height ?? NODE_H));
      right = Math.max(right, p.x + (sizes[c.id]?.width ?? MIN_W));
    }
  }
  const origin = { x: 0, y: connected.length ? bottom + BLOCK_GAP : 0 };
  Object.assign(out, gridLayout(loose.map((n) => ({ id: n.id, size: sizes[n.id] })), origin, right));
  return out;
}
