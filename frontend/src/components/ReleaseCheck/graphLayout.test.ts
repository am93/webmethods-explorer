import type { ReleaseGEdge, ReleaseGNode } from "../../api/releaseTypes";
import { getTheme } from "../../theme/themes";
import { MIN_W } from "../DependencyGraph/textFit";
import {
  aggregateEdges, chipsOf, edgeLook, edgeTitle, gridLayout, LABEL_H, labelWidth, layoutReleaseGraph, NODE_H, nodeWidth, roundedPath,
  type Point,
} from "./graphLayout";

const n = (pkg: string, state: ReleaseGNode["state"] = "dimmed", pool: string[] = ["XYZ-1"]): ReleaseGNode => ({
  id: `pkg:${pkg}`, package: pkg, role: state === "new" ? "new" : "pool", state, pool_tickets: pool, new_entity_count: 0,
  finding_count: state === "dimmed" ? 0 : 2,
});
const e = (source: string, target: string, kind: ReleaseGEdge["kind"], count = 1): ReleaseGEdge => ({ source: `pkg:${source}`, target: `pkg:${target}`, kind, count });

test("edges keep the given direction, add counts per family and drop shared kinds, loops and unknown ends", () => {
  const nodes = [n("New", "new"), n("Pool", "match"), n("Other", "match")];
  const out = aggregateEdges(nodes, [
    e("New", "Pool", "depends_on_pool_entity", 2),
    e("New", "Pool", "depends_on_pool_package", 3),
    e("Pool", "New", "used_by_pool_entity", 1),
    e("New", "Other", "shared_package"),
    e("Pool", "Pool", "depends_on_pool_package"),
    e("New", "Ghost", "depends_on_pool_entity"),
  ]);
  expect(out).toEqual([
    { id: "pkg:New|pkg:Pool|depends_on", source: "pkg:New", target: "pkg:Pool", family: "depends_on", kinds: ["depends_on_pool_entity", "depends_on_pool_package"],
      byKind: { depends_on_pool_entity: 2, depends_on_pool_package: 3 }, count: 5 },
    { id: "pkg:Pool|pkg:New|used_by", source: "pkg:Pool", target: "pkg:New", family: "used_by", kinds: ["used_by_pool_entity"],
      byKind: { used_by_pool_entity: 1 }, count: 1 },
  ]);
  // the merged count keeps its entity / package detail in the tooltip and accessible name
  expect(edgeTitle(out[0])).toBe("New (new ticket) uses Pool (pool): 5 findings (2 entity, 3 package)");
  expect(edgeTitle(out[1])).toBe("New (new ticket) is used by Pool (pool): 1 finding (1 entity)");
});

test("depends_on and used_by edges look different (dash pattern) and use theme colours", () => {
  for (const id of ["dark", "light", "mocha"] as const) {
    const t = getTheme(id).tokens;
    expect(edgeLook("depends_on", t)).toEqual({ color: t.accent });
    expect(edgeLook("used_by", t)).toEqual({ color: t.evInferred, dash: "6 4" });
  }
});

test("chips: at most three tickets plus the hidden count", () => {
  expect(chipsOf(["A-1", "A-2"])).toEqual({ shown: ["A-1", "A-2"], more: 0 });
  expect(chipsOf(["A-1", "A-2", "A-3", "A-4", "A-5"])).toEqual({ shown: ["A-1", "A-2", "A-3"], more: 2 });
});

test("node width grows with the name and stays within bounds", () => {
  expect(nodeWidth(n("P"))).toBe(MIN_W);
  expect(nodeWidth(n("AVeryLongPackageNameForTheReleaseCheck"))).toBeGreaterThan(nodeWidth(n("Short")));
  expect(nodeWidth(n("X".repeat(400)))).toBeLessThanOrEqual(320);
});

type Rect = { id: string; x: number; y: number; w: number; h: number };
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("40 pool packages of mixed name lengths plus a connected part: no two boxes overlap", async () => {
  const nodes = [
    ...Array.from({ length: 40 }, (_, i) => n(`Pkg${i}${"x".repeat((i * 7) % 30)}`)),
    n("New", "new"), n("HitA", "match"), n("HitB", "match"), n("SharedOnly", "match"),
  ];
  const edges = aggregateEdges(nodes, [e("New", "HitA", "depends_on_pool_entity"), e("HitB", "New", "used_by_pool_package")]);
  const sizes = Object.fromEntries(nodes.map((x) => [x.id, { width: nodeWidth(x), height: NODE_H }]));
  const lay = await layoutReleaseGraph(nodes, edges, sizes);
  const pos = lay.pos;
  expect(Object.keys(pos).sort()).toEqual(nodes.map((x) => x.id).sort());
  const rects: Rect[] = nodes.map((x) => ({ id: x.id, ...pos[x.id], w: sizes[x.id].width, h: NODE_H }));
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    expect(overlaps(rects[i], rects[j]), `${rects[i].id} / ${rects[j].id}`).toBe(false);
  }
  // the edgeless packages form a grid below the connected part: affected first, the not affected ones after
  const bottomOfConnected = Math.max(...["pkg:New", "pkg:HitA", "pkg:HitB"].map((id) => pos[id].y + NODE_H));
  for (const x of nodes.filter((x) => x.state === "dimmed")) expect(pos[x.id].y).toBeGreaterThan(bottomOfConnected);
  expect(pos["pkg:SharedOnly"]).toEqual({ x: 0, y: expect.any(Number) });
  const cols = new Set(nodes.filter((x) => x.state === "dimmed").map((x) => pos[x.id].x)).size;
  expect(cols).toBeGreaterThan(3); // a grid, not one giant row or column
  expect(cols).toBeLessThan(41);
});

test("grid: row-major, column width = widest node of the column", () => {
  const pos = gridLayout([
    { id: "a", size: { width: 100, height: 40 } }, { id: "b", size: { width: 300, height: 40 } },
    { id: "c", size: { width: 200, height: 60 } }, { id: "d", size: { width: 100, height: 40 } },
  ], { x: 0, y: 10 });
  // 4 nodes -> ceil(sqrt(8)) = 3 columns; gaps 40 x 30; row 1 is as high as its highest node (60)
  expect(pos).toEqual({ a: { x: 0, y: 10 }, b: { x: 140, y: 10 }, c: { x: 480, y: 10 }, d: { x: 0, y: 100 } });
});

test("an empty graph has no positions", async () => {
  expect(await layoutReleaseGraph([], [], {})).toEqual({ pos: {}, routes: {}, order: [] });
});

/** Does the segment a-b pass through the inside of the rectangle (shrunk by 1px, so touching the border is fine)? */
function crosses(a: Point, b: Point, r: { x: number; y: number; w: number; h: number }): boolean {
  const [x0, x1, y0, y1] = [r.x + 1, r.x + r.w - 1, r.y + 1, r.y + r.h - 1];
  for (let i = 0; i <= 50; i++) {
    const x = a.x + ((b.x - a.x) * i) / 50;
    const y = a.y + ((b.y - a.y) * i) / 50;
    if (x > x0 && x < x1 && y > y0 && y < y1) return true;
  }
  return false;
}

test("a package pair with edges both ways (equal widths, one row): separate routes around the boxes, distinct labels", async () => {
  // also a third package so the pair is not alone, and a longer chain like the mock
  const nodes = [n("AlphaPkg", "new"), n("BravoPkg", "match"), n("Charlie", "match")];
  nodes[0].pool_tickets = ["XYZ-1"]; // same chip row -> equal widths
  const edges = aggregateEdges(nodes, [
    e("AlphaPkg", "BravoPkg", "depends_on_pool_entity", 2),
    e("BravoPkg", "AlphaPkg", "used_by_pool_entity", 3),
    e("AlphaPkg", "Charlie", "depends_on_pool_package", 1),
  ]);
  const sizes = Object.fromEntries(nodes.map((x) => [x.id, { width: nodeWidth(x), height: NODE_H }]));
  expect(sizes["pkg:AlphaPkg"].width).toBe(sizes["pkg:BravoPkg"].width);
  const lay = await layoutReleaseGraph(nodes, edges, sizes);
  const rects = nodes.map((x) => ({ id: x.id, ...lay.pos[x.id], w: sizes[x.id].width, h: NODE_H }));
  const there = edges.find((x) => x.family === "depends_on" && x.target === "pkg:BravoPkg")!;
  const back = edges.find((x) => x.family === "used_by")!;
  for (const ed of edges) {
    const r = lay.routes[ed.id];
    expect(r, ed.id).toBeDefined();
    expect(r.points.length).toBeGreaterThanOrEqual(2);
    // no segment runs through a box (start/end sit on the borders of their own boxes)
    for (let i = 1; i < r.points.length; i++) for (const box of rects) {
      expect(crosses(r.points[i - 1], r.points[i], box), `${ed.id} segment ${i} through ${box.id}`).toBe(false);
    }
    expect(r.label).not.toBeNull();
  }
  // the two edges of the pair take different paths and their labels have their own places (no overlap)
  expect(roundedPath(lay.routes[there.id].points)).not.toBe(roundedPath(lay.routes[back.id].points));
  const labels = edges.map((ed) => ({ ...lay.routes[ed.id].label!, w: labelWidth(ed.count), h: LABEL_H }));
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
    const [a, b] = [labels[i], labels[j]];
    const apart = Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2;
    expect(apart, `labels ${i} and ${j}`).toBe(true);
  }
  // no label sits on a box
  for (const l of labels) for (const box of rects) {
    const inside = l.x > box.x && l.x < box.x + box.w && l.y > box.y && l.y < box.y + box.h;
    expect(inside).toBe(false);
  }
  // visual order: the layered block (by column) first
  expect(lay.order).toHaveLength(3);
  const xs = lay.order.map((id) => lay.pos[id].x);
  expect([...xs].sort((a, b) => a - b)).toEqual(xs);
});

test("roundedPath: straight start and end, rounded corners", () => {
  expect(roundedPath([{ x: 0, y: 0 }, { x: 100, y: 0 }])).toBe("M 0 0 L 100 0");
  expect(roundedPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }])).toBe("M 0 0 L 92 0 Q 100 0 100 8 L 100 50");
  expect(roundedPath([{ x: 0, y: 0 }])).toBe("");
});
