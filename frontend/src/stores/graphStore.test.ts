import { describe, expect, it } from "vitest";
import { MAX_NODES, buildRequest, collapsePackage, graphReducer, highlightSets, initialGraphState, mergeGraph } from "./graphStore";
import { mockGraph } from "../components/DependencyGraph/mock";
import type { GraphEdge, GraphNode, GraphResponse } from "../api/graphTypes";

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

describe("related-entity expansion (reference packages)", () => {
  const pe = (source: string, target: string) => ({
    id: `pkg:${source}->pkg:${target}:references`, source: `pkg:${source}`, target: `pkg:${target}`, relationship_type: "references",
    confidence: "static" as const, resolution_status: "resolved" as const, discovery_methods: [], count: 2, has_error: false,
  });
  // Ref -> Dep, Dep -> Ref, Ref -> Other, Dep -> Other
  const edges = [pe("Ref", "Dep"), pe("Dep", "Ref"), pe("Ref", "Other"), pe("Dep", "Other")];

  it("expand outgoing/incoming of a package lists its neighbours per direction", async () => {
    const { relatedEntries } = await import("./graphStore");
    expect(relatedEntries(edges, "Ref", "outgoing").map((e) => e.package).sort()).toEqual(["Dep", "Other"]);
    expect(relatedEntries(edges, "Ref", "incoming")).toEqual([{ anchor: "Ref", package: "Dep", direction: "incoming" }]);
  });

  it("'>' on a dependent package relates it to the reference only, in both directions", async () => {
    const { relatedEntriesForToggle } = await import("./graphStore");
    expect(relatedEntriesForToggle(edges, "Dep", ["Ref"]).map((e) => `${e.anchor}>${e.package}:${e.direction}`).sort())
      .toEqual(["Ref>Dep:incoming", "Ref>Dep:outgoing"]);
  });

  it("'>' on a reference opens its neighbours (other references only show its own related entities); without an adjacent reference it falls back to neighbours", async () => {
    const { relatedEntriesForToggle } = await import("./graphStore");
    expect(relatedEntriesForToggle(edges, "Ref", ["Ref"]).length).toBe(3);
    const far = [pe("Dep", "Far")];
    expect(relatedEntriesForToggle(far, "Far", ["Ref"])).toEqual([{ anchor: "Dep", package: "Far", direction: "outgoing" }]);
  });

  it("'>' on one of several references never opens another reference (its own entities toward it show instead)", async () => {
    const { relatedEntriesForToggle } = await import("./graphStore");
    // PkgA -> PkgB, PkgA -> PkgC, PkgB -> PkgC (all three share ticket XYZ-1234), PkgA -> Lib (no reference)
    const t = [pe("PkgA", "PkgB"), pe("PkgA", "PkgC"), pe("PkgB", "PkgC"), pe("PkgA", "Lib")];
    const refs = ["PkgA", "PkgB", "PkgC"];
    expect(relatedEntriesForToggle(t, "PkgA", refs).map((e) => `${e.anchor}>${e.package}:${e.direction}`).sort())
      .toEqual(["PkgA>Lib:outgoing", "PkgB>PkgA:incoming", "PkgC>PkgA:incoming"]);
    expect(relatedEntriesForToggle(t, "PkgB", refs).map((e) => `${e.anchor}>${e.package}:${e.direction}`).sort())
      .toEqual(["PkgA>PkgB:outgoing", "PkgC>PkgB:incoming"]);
  });

  it("only the packages the user opened read related-open, not anchors or counterparts of another package's '>'", () => {
    const box = (n: string) => ({ id: `pkg:${n}`, kind: "package" as const, label: n, package: n, expandable: true, expanded: false, related_open: true });
    const res = { nodes: ["PkgA", "PkgB", "PkgC", "Lib"].map(box), edges: [], truncated: false, stats: { nodes: 4, edges: 0, unresolved: 0 } };
    const open = (st: typeof s) => Object.values(st.nodes).filter((n) => n.related_open).map((n) => n.package).sort();
    const aToLib = { anchor: "PkgA", package: "Lib", direction: "outgoing" as const };
    let s = graphReducer(initialGraphState, { type: "addRelated", origin: "PkgA",
      entries: [{ anchor: "PkgB", package: "PkgA", direction: "incoming" }, aToLib] });
    s = graphReducer(s, { type: "replace", response: res }); // the backend marks every anchor and package open
    expect(open(s)).toEqual(["PkgA"]);
    // Lib's own '>' adds nothing new but makes Lib an owner; closing it again keeps PkgA's entry
    s = graphReducer(s, { type: "addRelated", origin: "Lib", entries: [aToLib] });
    expect(open(s)).toEqual(["Lib", "PkgA"]);
    s = graphReducer(s, { type: "closeRelated", name: "Lib" });
    expect(open(s)).toEqual(["PkgA"]);
    expect(s.related).toContainEqual(aToLib);
    // "Expand outgoing" on PkgC: PkgC and the package it draws read open
    s = graphReducer(s, { type: "addRelated", origin: "PkgC", menu: true, entries: [{ anchor: "PkgC", package: "PkgB", direction: "outgoing" }] });
    expect(open(s)).toEqual(["PkgA", "PkgB", "PkgC"]);
    s = graphReducer(s, { type: "closeRelated", name: "PkgC" });
    expect(s.opened).toEqual([]);
    expect(open(s)).toEqual(["PkgA"]);
    s = graphReducer(s, { type: "closeRelated", name: "PkgA" });
    expect(s.related).toEqual([]);
    expect(s.owners).toEqual({});
    expect(open(s)).toEqual([]);
  });

  it("reducer adds without duplicates, drops by predicate, and the request carries expand_related", () => {
    const e = { anchor: "Ref", package: "Dep", direction: "outgoing" as const };
    let s = graphReducer(initialGraphState, { type: "addRelated", entries: [e] });
    s = graphReducer(s, { type: "addRelated", entries: [e] });
    expect(s.related).toEqual([e]);
    expect(buildRequest("i", ["pkg:Ref"], s).expand_related).toEqual([e]);
    s = graphReducer(s, { type: "dropRelated", drop: (x) => x.package === "Dep" });
    expect(s.related).toEqual([]);
  });
});

describe("node limit", () => {
  const n = (id: string): GraphNode => ({ id, kind: "asset", label: id, package: "P", expandable: true, expanded: false });
  const res = (ids: string[], edges: [string, string][] = [], truncated = false) => ({
    nodes: ids.map(n), truncated, stats: { nodes: ids.length, edges: edges.length, unresolved: 0 },
    edges: edges.map(([source, target]): GraphEdge => ({
      id: `${source}>${target}`, source, target, relationship_type: "references", confidence: "static",
      resolution_status: "resolved", discovery_methods: [], count: 1, has_error: false,
    })),
  });
  const many = Array.from({ length: MAX_NODES - 1 }, (_, i) => `a${i}`);

  it("keeps existing nodes, adds up to the limit, drops edges to the rest and says truncated", () => {
    const full = graphReducer(initialGraphState, { type: "replace", response: res(many) });
    const s = graphReducer(full, { type: "merge", response: res(["a0", "x", "y"], [["a0", "x"], ["a0", "y"]]) });
    expect(Object.keys(s.nodes)).toHaveLength(MAX_NODES);
    expect(s.nodes.x).toBeDefined();
    expect(s.nodes.y).toBeUndefined();
    expect(Object.keys(s.edges)).toEqual(["a0>x"]);
    expect(s.truncated).toBe(true);
    // A later small merge must not clear the warning; a replace starts afresh.
    expect(graphReducer(s, { type: "merge", response: res(["a1"]) }).truncated).toBe(true);
    expect(graphReducer(s, { type: "replace", response: res(["a1"]) }).truncated).toBe(false);
  });

  it("keeps the warning on a merge after a collapse took the graph under the limit", () => {
    const full = graphReducer(initialGraphState, { type: "replace", response: res(many) });
    const cut = graphReducer(full, { type: "merge", response: res(["x", "y"]) });
    const collapsed = graphReducer(cut, { type: "collapsePackage", name: "P" });
    const s = graphReducer(collapsed, { type: "merge", response: res(["a1"]) });
    expect(Object.keys(s.nodes).length).toBeLessThan(MAX_NODES);
    expect(s.truncated).toBe(true);
  });

  it("applies to a replace too, counting unique ids", () => {
    const s = graphReducer(initialGraphState, { type: "replace", response: res([...many, ...many, "x", "y"]) });
    expect(Object.keys(s.nodes)).toHaveLength(MAX_NODES);
    expect(s.truncated).toBe(true);
  });
});
