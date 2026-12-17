import { describe, expect, it } from "vitest";
import { buildRequest, collapsePackage, graphReducer, highlightSets, initialGraphState, mergeGraph } from "./graphStore";
import { mockGraph } from "../components/DependencyGraph/mock";
import type { GraphResponse } from "../api/graphTypes";

const base = buildRequest("i1", [], initialGraphState);
const pkgGraph = mockGraph(base);
const expanded = mockGraph({ ...base, expand_packages: ["OrderMgmt"] });

describe("graph merge", () => {
  it("never duplicates nodes or edges when merging the same response twice", () => {
    let s = mergeGraph(initialGraphState, pkgGraph);
    const n = Object.keys(s.nodes).length, e = Object.keys(s.edges).length;
    s = mergeGraph(s, pkgGraph);
    expect(Object.keys(s.nodes)).toHaveLength(n);
    expect(Object.keys(s.edges)).toHaveLength(e);
  });
  it("merges overlapping responses by id", () => {
    let s = mergeGraph(initialGraphState, pkgGraph);
    s = mergeGraph({ ...s, expandedPackages: ["OrderMgmt"] }, expanded);
    const ids = Object.keys(s.nodes);
    expect(new Set(ids).size).toBe(ids.length);
    expect(s.nodes["asset:OrderMgmt.processOrder"]).toBeDefined();
    expect(s.nodes["pkg:OrderMgmt"].expanded).toBe(true);
  });
  it("handles cyclic graphs without looping in highlight", () => {
    const res: GraphResponse = { ...pkgGraph };
    const h = highlightSets(res.edges, ["pkg:OrderMgmt"]);
    expect(h.downstream.has("pkg:SharedUtils")).toBe(true);
    expect(h.upstream.has("pkg:SharedUtils")).toBe(true);
    expect(h.downstream.has("pkg:OrderMgmt")).toBe(false);
  });
});

describe("expand/collapse reducer", () => {
  it("expand is idempotent and collapse removes assets and their edges", () => {
    let s = graphReducer(initialGraphState, { type: "expandPackage", name: "OrderMgmt" });
    s = graphReducer(s, { type: "expandPackage", name: "OrderMgmt" });
    expect(s.expandedPackages).toEqual(["OrderMgmt"]);
    s = graphReducer(s, { type: "merge", response: expanded });
    expect(Object.keys(s.nodes).some((k) => k.startsWith("asset:OrderMgmt"))).toBe(true);
    s = graphReducer(s, { type: "collapsePackage", name: "OrderMgmt" });
    expect(s.expandedPackages).toEqual([]);
    expect(Object.keys(s.nodes).some((k) => k.startsWith("asset:OrderMgmt"))).toBe(false);
    expect(s.nodes["pkg:OrderMgmt"].expanded).toBe(false);
    for (const e of Object.values(s.edges)) expect(`${e.source}${e.target}`).not.toContain("asset:OrderMgmt");
    expect(collapsePackage(s, "OrderMgmt").nodes).toEqual(s.nodes);
  });
  it("clamps depth", () => {
    expect(graphReducer(initialGraphState, { type: "setDepth", depth: 99 }).depth).toBe(10);
    expect(graphReducer(initialGraphState, { type: "setDepth", depth: 0 }).depth).toBe(1);
  });
});

describe("buildRequest", () => {
  it("builds package-level requests and prunes empty filters", () => {
    const r = buildRequest("i1", ["pkg:A"], { ...initialGraphState, filters: { asset_types: [], confidences: ["static"] } });
    expect(r).toMatchObject({ instance_id: "i1", level: "package", seeds: ["A"], max_nodes: 300 });
    expect(r.filters).toEqual({ confidences: ["static"] });
  });
  it("builds entity-level requests with expand_packages", () => {
    const r = buildRequest("i1", ["asset:42"], { ...initialGraphState, depth: 3, direction: "incoming", expandedPackages: ["P"] });
    expect(r).toMatchObject({ level: "entity", seeds: ["42"], depth: 3, direction: "incoming", expand_packages: ["P"] });
  });
});
