import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import type { GraphEdge, GraphNode, RelatedExpansion } from "../api/graphTypes";
import { MAX_NODES } from "../stores/graphStore";
import { scanStore } from "../stores/scanStore";
import { useGraph } from "./useGraph";

vi.mock("../components/DependencyGraph/layout", async (orig) => ({
  ...(await orig<typeof import("../components/DependencyGraph/layout")>()), layoutGraph: async () => ({}),
}));

const acme: GraphNode = { id: "pkg:Acme", kind: "package", label: "Acme", package: "Acme", expandable: true, expanded: false };
const empty = { nodes: [], edges: [], truncated: false, stats: { nodes: 0, edges: 0, unresolved: 0 } };

function stubGraphApi() {
  const bodies: { seeds: string[]; level: string; direction: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(empty));
  }));
  return bodies;
}

afterEach(() => vi.unstubAllGlobals());

async function lookupSeeds(selection: string[], extraReferences: string[]) {
  const bodies = stubGraphApi();
  const { result } = renderHook(() => useGraph({ instanceId: "i1", selection, mock: false, extraReferences }));
  await waitFor(() => expect(bodies.length).toBe(1)); // the primary load
  await act(() => result.current.expandRelated(acme, "outgoing"));
  expect(bodies.length).toBe(2);
  expect(bodies[1]).toMatchObject({ level: "package", direction: "outgoing" });
  return bodies[1].seeds;
}

test("expand outgoing on a ticket package looks the neighbours up with the ticket, not the whole package", async () => {
  const seeds = await lookupSeeds(["ticket:XYZ-1234"], ["Acme", "Beta"]);
  expect(seeds).toEqual(["ticket:XYZ-1234"]);
  expect(seeds).not.toContain("Acme");
});

test("expand outgoing on a package that is also a plain seed uses the whole package (the plain seed wins)", async () => {
  expect(await lookupSeeds(["pkg:Acme", "ticket:XYZ-1234"], ["Acme"])).toEqual(["Acme"]);
});

test("expand outgoing on a package that is no reference uses the package itself", async () => {
  expect(await lookupSeeds(["ticket:XYZ-1234"], ["Beta"])).toEqual(["Acme"]);
});

describe("'>' on reference packages added through a ticket seed", () => {
  const box = (n: string): GraphNode => ({ id: `pkg:${n}`, kind: "package", label: n, package: n, expandable: true, expanded: false });
  const pe = (s: string, t: string): GraphEdge => ({
    id: `pkg:${s}->pkg:${t}:references`, source: `pkg:${s}`, target: `pkg:${t}`, relationship_type: "references",
    confidence: "static", resolution_status: "resolved", discovery_methods: [], count: 1, has_error: false,
  });
  // PkgA, PkgB, PkgC share ticket XYZ-1234 and call each other; Lib is a plain dependency of PkgA.
  const pkgEdges = [pe("PkgA", "PkgB"), pe("PkgA", "PkgC"), pe("PkgB", "PkgC"), pe("PkgA", "Lib")];
  const names = ["PkgA", "PkgB", "PkgC", "Lib"];

  async function setup() {
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { expand_related: RelatedExpansion[] };
      // Like the backend: every anchor and package of an expansion comes back marked related_open.
      const open = new Set(body.expand_related.flatMap((e) => [e.anchor, e.package]));
      const nodes = names.map((n) => ({ ...box(n), related_open: open.has(n) }));
      return new Response(JSON.stringify({ nodes, edges: pkgEdges, truncated: false, stats: { nodes: 4, edges: 4, unresolved: 0 } }));
    }));
    const hook = renderHook(() =>
      useGraph({ instanceId: "i1", selection: ["ticket:XYZ-1234"], mock: false, extraReferences: ["PkgA", "PkgB", "PkgC"] }));
    await waitFor(() => expect(Object.keys(hook.result.current.state.nodes).length).toBe(4));
    return hook.result;
  }
  type R = Awaited<ReturnType<typeof setup>>;
  const openSet = (r: R) => Object.values(r.current.state.nodes).filter((n) => n.related_open).map((n) => n.package).sort();
  const click = async (r: R, n: string) => {
    act(() => r.current.toggleRelated(r.current.state.nodes[`pkg:${n}`]));
    await waitFor(() => expect(r.current.loading).toBe(false));
  };

  test("clicking one reference opens only it; clicking again closes it; another reference opens alone", async () => {
    const r = await setup();
    await click(r, "PkgA");
    expect(openSet(r)).toEqual(["PkgA"]);
    expect(r.current.state.related).toContainEqual({ anchor: "PkgA", package: "Lib", direction: "outgoing" }); // Lib drawn, not open
    await click(r, "PkgA");
    expect(r.current.state.related).toEqual([]);
    expect(openSet(r)).toEqual([]);
    await click(r, "PkgB");
    expect(openSet(r)).toEqual(["PkgB"]);
  });

  test("closing one open reference keeps another open reference and its entries", async () => {
    const r = await setup();
    await click(r, "PkgA");
    await click(r, "PkgB");
    expect(openSet(r)).toEqual(["PkgA", "PkgB"]);
    const pkgB = r.current.state.related.filter((e) => e.package === "PkgB");
    expect(pkgB).toContainEqual({ anchor: "PkgA", package: "PkgB", direction: "outgoing" });
    await click(r, "PkgA");
    expect(openSet(r)).toEqual(["PkgB"]);
    expect(r.current.state.related).toEqual(pkgB);
  });

  test("opening and closing a counterpart package leaves the reference package open", async () => {
    const r = await setup();
    await click(r, "PkgA");
    const before = r.current.state.related;
    await click(r, "Lib");
    expect(openSet(r)).toEqual(["Lib", "PkgA"]);
    await click(r, "Lib");
    expect(openSet(r)).toEqual(["PkgA"]);
    expect(r.current.state.related).toEqual(before);
  });
});

test("a finished scan refetches the graph, keeps neighbour expansions and keeps the view", async () => {
  const node = (id: string): GraphNode => ({ id: `pkg:${id}`, kind: "package", label: id, package: id, expandable: true, expanded: false });
  let scanned = false;
  const bodies: { seeds: string[]; direction: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { seeds: string[]; direction: string };
    bodies.push(body);
    const names = body.seeds[0] === "Acme" && body.direction === "outgoing" // the neighbour expansion
      ? ["Acme", scanned ? "New" : "Old"] : ["Acme", ...(scanned ? [] : ["Gone"])];
    return new Response(JSON.stringify({ ...empty, nodes: names.map(node) }));
  }));
  const { result } = renderHook(() => useGraph({ instanceId: "i9", selection: ["pkg:Acme"], mock: false }));
  const ids = () => Object.keys(result.current.state.nodes).sort();
  await waitFor(() => expect(ids()).toEqual(["pkg:Acme", "pkg:Gone"]));
  await act(() => result.current.expandNeighbors(acme, "outgoing"));
  expect(ids()).toEqual(["pkg:Acme", "pkg:Gone", "pkg:Old"]);

  act(() => scanStore.finished("other"));
  expect(bodies.length).toBe(2);

  scanned = true;
  act(() => scanStore.finished("i9"));
  await waitFor(() => expect(ids()).toEqual(["pkg:Acme", "pkg:New"]));
  expect(result.current.keepViewRef.current).toBe(true);
  act(() => result.current.collapsePackage("Acme"));
  expect(result.current.keepViewRef.current).toBe(false);
});

describe("neighbour expansions around a scan refresh", () => {
  const pkg = (id: string): GraphNode => ({ id: `pkg:${id}`, kind: "package", label: id, package: id, expandable: true, expanded: false });
  const hidden: GraphNode = { id: "a1", kind: "asset", label: "a1", package: "Beta", asset_id: "a1", expandable: true, expanded: false };
  const reply = (nodes: GraphNode[]) => new Response(JSON.stringify({ ...empty, nodes }));

  /** `answer(isNeighbourExpansion, nthRequest)` returns the nodes, or a promise to hold the response back. */
  async function setup(iid: string, answer: (expansion: boolean, n: number) => GraphNode[] | Promise<GraphNode[]>) {
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
      const { direction } = JSON.parse(String(init?.body)) as { direction: string };
      return reply(await answer(direction === "outgoing", ++n));
    }));
    const { result } = renderHook(() => useGraph({ instanceId: iid, selection: ["pkg:Acme"], mock: false }));
    await waitFor(() => expect(result.current.state.nodes["pkg:Acme"]).toBeDefined());
    return result;
  }
  const ids = (r: { current: ReturnType<typeof useGraph> }) => Object.keys(r.current.state.nodes).sort();
  const deferred = () => {
    let release!: (nodes: GraphNode[]) => void;
    const promise = new Promise<GraphNode[]>((res) => { release = res; });
    return { promise, release };
  };

  test("an expansion that resolves while the refresh is in flight survives it", async () => {
    const held = deferred();
    const r = await setup("i-late", (expansion, n) => (expansion ? [pkg("Late")] : n === 1 ? [pkg("Acme")] : held.promise));
    act(() => scanStore.finished("i-late"));
    await act(() => r.current.expandNeighbors(acme, "outgoing"));
    await act(async () => held.release([pkg("Acme"), pkg("Fresh")]));
    await waitFor(() => expect(ids(r)).toEqual(["pkg:Acme", "pkg:Fresh", "pkg:Late"]));
  });

  test("an expansion started before the scan does not merge pre-scan data after it", async () => {
    const held = deferred();
    const r = await setup("i-old", (expansion, n) => (!expansion ? [pkg("Acme")] : n === 2 ? held.promise : [pkg("New")]));
    let done!: Promise<void>;
    act(() => { done = r.current.expandNeighbors(acme, "outgoing"); });
    await act(async () => scanStore.finished("i-old"));
    await act(async () => { held.release([pkg("Old")]); await done; });
    expect(ids(r)).toEqual(["pkg:Acme", "pkg:New"]);
  });

  test("a refresh does not bring back assets hidden with 'Hide all assets'", async () => {
    let scans = 0;
    const r = await setup("i-hide", (expansion) => (expansion ? [hidden, pkg("Beta")] : [pkg("Acme"), ...(scans ? [pkg("Fresh")] : [])]));
    await act(() => r.current.expandNeighbors(acme, "outgoing"));
    await act(async () => r.current.expandPackage("Beta"));
    await act(async () => r.current.collapsePackage("Beta"));
    scans++;
    await act(async () => scanStore.finished("i-hide"));
    await waitFor(() => expect(ids(r)).toContain("pkg:Fresh"));
    expect(ids(r)).toEqual(["pkg:Acme", "pkg:Beta", "pkg:Fresh"]);
  });
});

describe("late Expand responses and the node limit", () => {
  const pkg = (id: string): GraphNode => ({ id: `pkg:${id}`, kind: "package", label: id, package: id, expandable: true, expanded: false });
  const reply = (nodes: GraphNode[], edges: GraphEdge[] = []) => new Response(JSON.stringify({ ...empty, nodes, edges }));

  /** Primary requests answer at once; `outgoing`/`incoming` expansions are held until released. */
  function stub(primary: () => GraphNode[] = () => [pkg("Acme")]) {
    const held: { resolve: (r: Response) => void; reject: (e: Error) => void }[] = [];
    vi.stubGlobal("fetch", vi.fn((_u: string, init?: RequestInit) => {
      const { direction } = JSON.parse(String(init?.body)) as { direction: string };
      if (direction === "both") return Promise.resolve(reply(primary()));
      return new Promise<Response>((resolve, reject) => held.push({ resolve, reject }));
    }));
    return held;
  }
  async function setup() {
    const hook = renderHook(
      (p: { instanceId: string; selection: string[] }) => useGraph({ ...p, mock: false }),
      { initialProps: { instanceId: "i1", selection: ["pkg:Acme"] } },
    );
    await waitFor(() => expect(hook.result.current.state.nodes["pkg:Acme"]).toBeDefined());
    return hook;
  }
  const changes: [string, (h: Awaited<ReturnType<typeof setup>>) => void][] = [
    ["the instance changed", (h) => h.rerender({ instanceId: "i2", selection: ["pkg:Acme"] })],
    ["the selection changed", (h) => h.rerender({ instanceId: "i1", selection: ["pkg:Other"] })],
    ["the graph was reset", (h) => act(() => h.result.current.reset())],
  ];

  test.each(changes)("a neighbour expansion answered after %s is dropped", async (_, change) => {
    const held = stub();
    const h = await setup();
    let done!: Promise<void>;
    act(() => { done = h.result.current.expandNeighbors(acme, "outgoing"); });
    change(h);
    await act(async () => { held[0].resolve(reply([pkg("Stale")])); await done; });
    expect(h.result.current.state.nodes["pkg:Stale"]).toBeUndefined();
  });

  test.each(["expandNeighbors", "expandRelated"] as const)("a late %s failure is not shown on another graph", async (fn) => {
    const held = stub();
    const h = await setup();
    let done!: Promise<void>;
    act(() => { done = h.result.current[fn](acme, "outgoing"); });
    h.rerender({ instanceId: "i2", selection: ["pkg:Acme"] });
    await act(async () => { held[0].reject(new Error("boom")); await done; });
    expect(h.result.current.error).toBeNull();
  });

  const pe = (s: string, t: string): GraphEdge => ({
    id: `pkg:${s}->pkg:${t}:references`, source: `pkg:${s}`, target: `pkg:${t}`, relationship_type: "references",
    confidence: "static", resolution_status: "resolved", discovery_methods: [], count: 1, has_error: false,
  });

  test("an expandRelated answered after an instance change is dropped", async () => {
    const held = stub();
    const h = await setup();
    let done!: Promise<void>;
    act(() => { done = h.result.current.expandRelated(acme, "outgoing"); });
    h.rerender({ instanceId: "i2", selection: ["pkg:Acme"] });
    await act(async () => { held[0].resolve(reply([], [pe("Acme", "Lib")])); await done; });
    expect(h.result.current.state.related).toEqual([]);
  });

  test("two overlapping expandRelated calls both apply", async () => {
    const held = stub();
    const h = await setup();
    let out!: Promise<void>, inc!: Promise<void>;
    act(() => { out = h.result.current.expandRelated(acme, "outgoing"); });
    act(() => { inc = h.result.current.expandRelated(acme, "incoming"); });
    await act(async () => { held[0].resolve(reply([], [pe("Acme", "Lib")])); await out; });
    await act(async () => { held[1].resolve(reply([], [pe("User", "Acme")])); await inc; });
    expect(h.result.current.state.related.map((r) => r.package)).toEqual(["Lib", "User"]);
  });

  test("a neighbour expansion answered after a related expansion replaced the graph is dropped", async () => {
    const held = stub();
    const h = await setup();
    let done!: Promise<void>;
    act(() => { done = h.result.current.expandNeighbors(acme, "outgoing"); });
    let rel!: Promise<void>;
    act(() => { rel = h.result.current.expandRelated(acme, "incoming"); });
    await act(async () => { held[1].resolve(reply([], [pe("User", "Acme")])); await rel; });
    await waitFor(() => expect(h.result.current.loading).toBe(false));
    await act(async () => { held[0].resolve(reply([pkg("Stale")])); await done; });
    expect(h.result.current.state.nodes["pkg:Stale"]).toBeUndefined();
  });

  test("a scan replay respects the node limit", async () => {
    const primary = () => [pkg("Acme"), ...Array.from({ length: 298 }, (_, i) => pkg(`P${i}`))];
    const held = stub(primary);
    const h = await setup();
    let done!: Promise<void>;
    act(() => { done = h.result.current.expandNeighbors(acme, "outgoing"); });
    await act(async () => { held[0].resolve(reply([pkg("N1")])); await done; });
    act(() => scanStore.finished("i1"));
    await waitFor(() => expect(held.length).toBe(2));
    await act(async () => held[1].resolve(reply([pkg("N1"), pkg("N2")])));
    await waitFor(() => expect(h.result.current.truncated).toBe(true));
    expect(h.result.current.nodes.length).toBe(MAX_NODES);
  });
});
