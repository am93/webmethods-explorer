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

  it("'>' on a reference opens all neighbours; without an adjacent reference it falls back to neighbours", async () => {
    const { relatedEntriesForToggle } = await import("./graphStore");
    expect(relatedEntriesForToggle(edges, "Ref", ["Ref"]).length).toBe(3);
    const far = [pe("Dep", "Far")];
    expect(relatedEntriesForToggle(far, "Far", ["Ref"])).toEqual([{ anchor: "Dep", package: "Far", direction: "outgoing" }]);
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
