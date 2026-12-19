import type { ReleaseGEdge, ReleaseGNode } from "../../api/releaseTypes";
import { getTheme } from "../../theme/themes";
import { MIN_W } from "../DependencyGraph/textFit";
import { aggregateEdges, chipsOf, edgeLook, gridLayout, layoutReleaseGraph, NODE_H, nodeWidth } from "./graphLayout";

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
    { id: "pkg:New|pkg:Pool|depends_on", source: "pkg:New", target: "pkg:Pool", family: "depends_on", kinds: ["depends_on_pool_entity", "depends_on_pool_package"], count: 5 },
    { id: "pkg:Pool|pkg:New|used_by", source: "pkg:Pool", target: "pkg:New", family: "used_by", kinds: ["used_by_pool_entity"], count: 1 },
  ]);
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
  const pos = await layoutReleaseGraph(nodes, edges, sizes);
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
  expect(await layoutReleaseGraph([], [], {})).toEqual({});
});
