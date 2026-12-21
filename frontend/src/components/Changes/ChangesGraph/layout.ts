import ELK from "elkjs/lib/elk.bundled.js";
import { gridLayout, LABEL_H, labelWidth, type EdgeRoute, type Point, type Size } from "../../ReleaseCheck/graphLayout";
import { MIN_W, textWidth } from "../../DependencyGraph/textFit";
import { edgeCount, packageSummary, type ChangeEdgeSpec, type ChangeNodeSpec } from "./model";

/** Sizes and the ELK layout of the change graph (open packages are compound nodes that hold their entities). */

export const PKG_H = 54;
export const ENT_H = 46;
/** Height of an open package's title row; its entities start below it. */
export const HEADER_H = 40;
const PAD = 12;
const MAX_NODE_W = 340;
const BLOCK_GAP = 70;

/** Width of a package's title row: stripe + padding, icon, name, count badge, chevron. */
export function packageWidth(n: ChangeNodeSpec): number {
  const p = n.pkg;
  const w = 4 + 20 + 8 + 14 + 6 + textWidth(p.name, 12, 500) + 6 + 10 + textWidth(String(p.change_count), 10, 600) + 6 + 22;
  const sub = 4 + 20 + 8 + 20 + textWidth(packageSummary(p), 10) + 10;
  return Math.min(MAX_NODE_W, Math.max(MIN_W + 20, Math.ceil(Math.max(w, sub))));
}

/** Width of an entity box: icon, name, state badge; the second row has the type and package. */
export function entityWidth(n: ChangeNodeSpec): number {
  const e = n.entity!;
  const title = 4 + 20 + 8 + 13 + 6 + textWidth(e.name, 12) + 6 + textWidth(e.state, 10, 600) + 10;
  const sub = 4 + 20 + 8 + 19 + textWidth(`${e.type ?? "unknown type"} · ${e.qualified_name}`, 10);
  return Math.min(MAX_NODE_W, Math.max(MIN_W, Math.ceil(Math.max(title, sub))));
}

/** Size of a node that is not an open package (an open package gets its size from the layout). */
export const leafSize = (n: ChangeNodeSpec): Size =>
  n.kind === "entity" ? { width: entityWidth(n), height: ENT_H } : { width: packageWidth(n), height: PKG_H };

export interface ChangeLayout {
  /** Top-level nodes: absolute; entities: relative to their package (React Flow `parentId`). */
  pos: Record<string, Point>;
  /** Size of every node (open packages: the box around their entities). */
  size: Record<string, Size>;
  /** Edge routes in absolute coordinates. */
  routes: Record<string, EdgeRoute>;
  /** Node ids in visual order, each open package right before its entities (tab order; parents first). */
  order: string[];
}

interface ElkPoint { x: number; y: number }
interface ElkNodeOut { id: string; x?: number; y?: number; width?: number; height?: number; children?: ElkNodeOut[] }
interface ElkEdgeOut {
  id: string;
  sections?: { startPoint: ElkPoint; endPoint: ElkPoint; bendPoints?: ElkPoint[] }[];
  labels?: { x?: number; y?: number; width?: number; height?: number }[];
}

const elk = new ELK();

const OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.hierarchyHandling": "INCLUDE_CHILDREN",
  // Edge sections in root coordinates: React Flow draws edges in flow coordinates.
  "elk.json.edgeCoords": "ROOT",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.layered.spacing.nodeNodeBetweenLayers": "80",
  "elk.layered.spacing.edgeNodeBetweenLayers": "25",
  "elk.spacing.nodeNode": "30",
  "elk.spacing.edgeEdge": "14",
  "elk.spacing.edgeNode": "20",
  "elk.spacing.edgeLabel": "4",
  "elk.edgeLabels.placement": "CENTER",
  "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  "elk.separateConnectedComponents": "true",
  "elk.spacing.componentComponent": "50",
};

const groupOptions = (minWidth: number) => ({
  "elk.padding": `[top=${HEADER_H},left=${PAD},bottom=${PAD},right=${PAD}]`,
  "elk.nodeSize.constraints": "MINIMUM_SIZE",
  "elk.nodeSize.minimum": `(${minWidth},${PKG_H})`,
});

/** One ELK run over some top-level nodes (with the entities of the open ones) and the edges among them. */
async function runElk(top: ChangeNodeSpec[], children: Map<string, ChangeNodeSpec[]>, edges: ChangeEdgeSpec[]) {
  return elk.layout({
    id: "root",
    layoutOptions: OPTIONS,
    children: top.map((n) => (n.expanded
      ? {
        id: n.id,
        layoutOptions: groupOptions(packageWidth(n)),
        children: (children.get(n.id) ?? []).map((c) => ({ id: c.id, ...leafSize(c) })),
      }
      : { id: n.id, ...leafSize(n) })),
    edges: edges.map((e) => ({
      id: e.id, sources: [e.source], targets: [e.target],
      labels: [{ id: `${e.id}#label`, text: String(edgeCount(e)), width: labelWidth(edgeCount(e)), height: LABEL_H }],
    })),
  });
}

function readNodes(res: ElkNodeOut, out: ChangeLayout, dx: number, dy: number) {
  for (const c of res.children ?? []) {
    out.pos[c.id] = { x: (c.x ?? 0) + dx, y: (c.y ?? 0) + dy };
    out.size[c.id] = { width: c.width ?? MIN_W, height: c.height ?? PKG_H };
    for (const k of c.children ?? []) {
      out.pos[k.id] = { x: k.x ?? 0, y: k.y ?? 0 };
      out.size[k.id] = { width: k.width ?? MIN_W, height: k.height ?? ENT_H };
    }
  }
}

/** Visual order: top-level ids as given, each followed by its children sorted top to bottom, left to right. */
function withChildren(top: string[], children: Map<string, ChangeNodeSpec[]>, pos: Record<string, Point>): string[] {
  return top.flatMap((id) => [
    id,
    ...(children.get(id) ?? []).map((c) => c.id).sort((a, b) => pos[a].y - pos[b].y || pos[a].x - pos[b].x),
  ]);
}

/**
 * Packages that take part in an edge (directly or through one of their entities) get a layered layout, left to
 * right, with ELK's orthogonal routes and label places. Every other package goes into a grid below (each open one
 * laid out on its own first, to know its size), so unconnected packages stay tidy.
 */
export async function layoutChanges(nodes: ChangeNodeSpec[], edges: ChangeEdgeSpec[]): Promise<ChangeLayout> {
  const out: ChangeLayout = { pos: {}, size: {}, routes: {}, order: [] };
  if (!nodes.length) return out;
  const parentOf = new Map(nodes.map((n) => [n.id, n.parent ?? n.id]));
  const children = new Map<string, ChangeNodeSpec[]>();
  for (const n of nodes) if (n.parent) children.set(n.parent, [...(children.get(n.parent) ?? []), n]);
  const linked = new Set(edges.flatMap((e) => [parentOf.get(e.source), parentOf.get(e.target)]));
  const top = nodes.filter((n) => !n.parent);
  const connected = top.filter((n) => linked.has(n.id));
  const loose = top.filter((n) => !linked.has(n.id));

  let bottom = 0;
  let right = 0;
  if (connected.length) {
    const res = await runElk(connected, children, edges);
    readNodes(res as ElkNodeOut, out, 0, 0);
    for (const n of connected) {
      bottom = Math.max(bottom, out.pos[n.id].y + out.size[n.id].height);
      right = Math.max(right, out.pos[n.id].x + out.size[n.id].width);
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
    const ids = connected.map((n) => n.id).sort((a, b) => out.pos[a].x - out.pos[b].x || out.pos[a].y - out.pos[b].y);
    out.order.push(...withChildren(ids, children, out.pos));
  }
  if (loose.length) {
    // Sizes of the open ones (their entities stacked); the grid then places all of them below the layered block.
    const open = loose.filter((n) => n.expanded);
    if (open.length) readNodes((await runElk(open, children, [])) as ElkNodeOut, out, 0, 0);
    for (const n of loose) if (!n.expanded) out.size[n.id] = leafSize(n);
    const origin = { x: 0, y: connected.length ? bottom + BLOCK_GAP : 0 };
    Object.assign(out.pos, gridLayout(loose.map((n) => ({ id: n.id, size: out.size[n.id] })), origin, right));
    out.order.push(...withChildren(loose.map((n) => n.id), children, out.pos));
  }
  return out;
}

/**
 * Fallback when the ELK layout fails: entities stacked inside their package, every package in a grid, no routes
 * (edges are then drawn straight).
 */
export function simpleChangeLayout(nodes: ChangeNodeSpec[]): ChangeLayout {
  const out: ChangeLayout = { pos: {}, size: {}, routes: {}, order: [] };
  const top = nodes.filter((n) => !n.parent);
  for (const p of top) {
    const kids = nodes.filter((n) => n.parent === p.id);
    if (!p.expanded) {
      out.size[p.id] = leafSize(p);
      continue;
    }
    let y = HEADER_H;
    let w = packageWidth(p);
    for (const k of kids) {
      out.pos[k.id] = { x: PAD, y };
      out.size[k.id] = leafSize(k);
      y += ENT_H + 12;
      w = Math.max(w, out.size[k.id].width + 2 * PAD);
    }
    out.size[p.id] = { width: w, height: y - 12 + PAD };
  }
  Object.assign(out.pos, gridLayout(top.map((n) => ({ id: n.id, size: out.size[n.id] })), { x: 0, y: 0 }));
  out.order = nodes.map((n) => n.id);
  return out;
}

export interface Rect { x: number; y: number; width: number; height: number }

/** Absolute box of a node (an entity's position is relative to its package). */
export function absoluteRect(lay: ChangeLayout, id: string, parent: string | null): Rect | null {
  const p = lay.pos[id];
  const s = lay.size[id];
  if (!p || !s) return null;
  const base = parent ? lay.pos[parent] : null;
  return { x: p.x + (base?.x ?? 0), y: p.y + (base?.y ?? 0), width: s.width, height: s.height };
}

/** Box around all top-level nodes and every edge route. */
export function layoutBounds(lay: ChangeLayout, topIds: string[]): Rect | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const id of topIds) {
    const r = absoluteRect(lay, id, null);
    if (!r) continue;
    xs.push(r.x, r.x + r.width);
    ys.push(r.y, r.y + r.height);
  }
  for (const r of Object.values(lay.routes)) for (const p of r.points) { xs.push(p.x); ys.push(p.y); }
  if (!xs.length) return null;
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/**
 * Viewport that shows `r` centred in a `w` x `h` pane with `pad` (share of the pane) free on each side, zoomed in
 * at most to `maxZoom`. Computed from the layout itself, so it never depends on React Flow having measured the
 * nodes (a package that just opened would otherwise be fitted at its old, closed size).
 */
export function viewportFor(r: Rect, w: number, h: number, pad: number, maxZoom: number, minZoom = 0.1) {
  const zoom = Math.max(minZoom, Math.min(maxZoom, (w * (1 - 2 * pad)) / Math.max(r.width, 1), (h * (1 - 2 * pad)) / Math.max(r.height, 1)));
  return { x: w / 2 - (r.x + r.width / 2) * zoom, y: h / 2 - (r.y + r.height / 2) * zoom, zoom };
}
