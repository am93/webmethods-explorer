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
  /** Findings per kind (entity level vs package level). */
  byKind: Partial<Record<FindingKind, number>>;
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
      ? {
        ...prev, count: prev.count + e.count, kinds: prev.kinds.includes(e.kind) ? prev.kinds : [...prev.kinds, e.kind],
        byKind: { ...prev.byKind, [e.kind]: (prev.byKind[e.kind] ?? 0) + e.count },
      }
      : { id, source: e.source, target: e.target, family, kinds: [e.kind], byKind: { [e.kind]: e.count }, count: e.count });
  }
  return [...out.values()];
}

const pkgOf = (id: string) => id.replace(/^pkg:/, "");

/** Tooltip / accessible name of an edge, e.g. "NotifyPkg uses DbAdapterPkg: 3 findings (2 entity, 1 package)". */
export function edgeTitle(e: FlowEdgeSpec): string {
  const verb = e.family === "depends_on" ? "uses" : "is used by";
  // depends_on: source = new ticket side, target = pool side; used_by: source = pool side, target = new side
  const [newSide, poolSide] = e.family === "depends_on" ? [e.source, e.target] : [e.target, e.source];
  const ent = (e.byKind.depends_on_pool_entity ?? 0) + (e.byKind.used_by_pool_entity ?? 0);
  const pkg = (e.byKind.depends_on_pool_package ?? 0) + (e.byKind.used_by_pool_package ?? 0);
  const detail = [ent ? `${ent} entity` : "", pkg ? `${pkg} package` : ""].filter(Boolean).join(", ");
  return `${pkgOf(newSide)} (new ticket) ${verb} ${pkgOf(poolSide)} (pool): ${e.count} ${e.count === 1 ? "finding" : "findings"}`
    + (detail ? ` (${detail})` : "");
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

export const LABEL_H = 14;
export const labelWidth = (count: number) => Math.ceil(textWidth(String(count), 10, 600)) + 10;

/** Route of an edge as computed by ELK: polyline points (start, bends, end) and the label's centre. */
export interface EdgeRoute { points: Point[]; label: Point | null }

export interface ReleaseLayout {
  pos: Record<string, Point>;
  routes: Record<string, EdgeRoute>;
  /** Node ids in visual order: the layered block by column then row, then the grid row by row (tab order). */
  order: string[];
}

interface ElkPoint { x: number; y: number }
interface ElkEdgeOut {
  id: string;
  sections?: { startPoint: ElkPoint; endPoint: ElkPoint; bendPoints?: ElkPoint[] }[];
  labels?: { x?: number; y?: number; width?: number; height?: number }[];
}

/**
 * Positions of all nodes and the routes of all edges. Packages with edges get an ELK layered layout (left to
 * right, like the explorer graph) whose orthogonal edge routes and label places are used as they are: ELK routes
 * around the boxes (also the reverse edge of a package pair that has edges both ways) and gives every count label
 * its own place. Every package without an edge (the grayed-out ones and those with only `shared_*` findings) goes
 * into a tidy grid below, affected first, then new-ticket packages, then the not affected ones, each by name.
 */
export async function layoutReleaseGraph(
  nodes: ReleaseGNode[], edges: FlowEdgeSpec[], sizes: Record<string, Size>,
): Promise<ReleaseLayout> {
  const out: ReleaseLayout = { pos: {}, routes: {}, order: [] };
  if (!nodes.length) return out;
  const linked = new Set(edges.flatMap((e) => [e.source, e.target]));
  const connected = nodes.filter((n) => linked.has(n.id));
  const loose = nodes
    .filter((n) => !linked.has(n.id))
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.package.localeCompare(b.package));
  let bottom = 0;
  let right = 0;
  if (connected.length) {
    const res = await elk.layout({
      id: "root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.layered.spacing.nodeNodeBetweenLayers": "90",
        "elk.layered.spacing.edgeNodeBetweenLayers": "25",
        "elk.spacing.nodeNode": "40",
        "elk.spacing.edgeEdge": "16",
        "elk.spacing.edgeNode": "20",
        "elk.spacing.edgeLabel": "4",
        "elk.edgeLabels.placement": "CENTER",
        "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
        "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
        "elk.separateConnectedComponents": "true",
        "elk.spacing.componentComponent": "60",
      },
      children: connected.map((n) => ({ id: n.id, ...sizes[n.id] })),
      edges: edges.map((e) => ({
        id: e.id, sources: [e.source], targets: [e.target],
        labels: [{ id: `${e.id}#label`, text: String(e.count), width: labelWidth(e.count), height: LABEL_H }],
      })),
    });
    for (const c of res.children ?? []) {
      const p = { x: c.x ?? 0, y: c.y ?? 0 };
      out.pos[c.id] = p;
      bottom = Math.max(bottom, p.y + (sizes[c.id]?.height ?? NODE_H));
      right = Math.max(right, p.x + (sizes[c.id]?.width ?? MIN_W));
    }
    for (const e of (res.edges ?? []) as ElkEdgeOut[]) {
      const sec = e.sections?.[0];
      if (!sec) continue;
      const l = e.labels?.[0];
      out.routes[e.id] = {
        points: [sec.startPoint, ...(sec.bendPoints ?? []), sec.endPoint].map((p) => ({ x: p.x, y: p.y })),
        label: l?.x != null && l.y != null ? { x: l.x + (l.width ?? 0) / 2, y: l.y + (l.height ?? 0) / 2 } : null,
      };
      for (const p of out.routes[e.id].points) bottom = Math.max(bottom, p.y);
    }
    out.order.push(...connected.map((n) => n.id).sort((a, b) => out.pos[a].x - out.pos[b].x || out.pos[a].y - out.pos[b].y));
  }
  const origin = { x: 0, y: connected.length ? bottom + BLOCK_GAP : 0 };
  Object.assign(out.pos, gridLayout(loose.map((n) => ({ id: n.id, size: sizes[n.id] })), origin, right));
  out.order.push(...loose.map((n) => n.id));
  return out;
}

/**
 * Fallback when the ELK layout fails: every package in the grid (same order as the grid of `layoutReleaseGraph`), no
 * routes (the edges are then drawn straight).
 */
export function simpleReleaseLayout(nodes: ReleaseGNode[], sizes: Record<string, Size>): ReleaseLayout {
  const sorted = [...nodes].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.package.localeCompare(b.package));
  return {
    pos: gridLayout(sorted.map((n) => ({ id: n.id, size: sizes[n.id] ?? { width: MIN_W, height: NODE_H } })), { x: 0, y: 0 }),
    routes: {},
    order: sorted.map((n) => n.id),
  };
}

/** SVG path through the points with rounded corners (radius up to 8, less on short segments). */
export function roundedPath(pts: Point[], radius = 8): string {
  if (pts.length < 2) return "";
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const r = Math.min(radius, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2);
    const p1 = { x: b.x + Math.sign(a.x - b.x) * r * (a.x !== b.x ? 1 : 0), y: b.y + Math.sign(a.y - b.y) * r * (a.y !== b.y ? 1 : 0) };
    const p2 = { x: b.x + Math.sign(c.x - b.x) * r * (c.x !== b.x ? 1 : 0), y: b.y + Math.sign(c.y - b.y) * r * (c.y !== b.y ? 1 : 0) };
    d += ` L ${p1.x} ${p1.y} Q ${b.x} ${b.y} ${p2.x} ${p2.y}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}
