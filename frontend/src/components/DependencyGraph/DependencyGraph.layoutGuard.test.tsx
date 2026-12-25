import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { GraphEdge, GraphNode, GraphResponse } from "../../api/graphTypes";
import DependencyGraph from "./index";
import { layoutGraph } from "./layout";
import { simpleGraphLayout } from "./simpleLayout";

vi.mock("./layout", async (orig) => ({ ...(await orig<typeof import("./layout")>()), layoutGraph: vi.fn(async () => ({})) }));

const FAILED = "Graph layout failed - showing a simple layout";
const TOO_BIG = /shown in a simple grid/;

const pkg = (i: number): GraphNode => ({ id: `pkg:P${i}`, kind: "package", label: `P${i}`, package: `P${i}`, expandable: true, expanded: false });
const edge = (s: number, t: number): GraphEdge => ({
  id: `e${s}-${t}`, source: `pkg:P${s}`, target: `pkg:P${t}`, relationship_type: "references",
  confidence: "static", resolution_status: "resolved", discovery_methods: [], count: 1, has_error: false,
});

function show(nodes: number, edges: number) {
  const all = Array.from({ length: nodes }, (_, s) => Array.from({ length: nodes }, (_, t) => [s, t])).flat()
    .filter(([s, t]) => s !== t).slice(0, edges);
  const res: GraphResponse = {
    nodes: Array.from({ length: nodes }, (_, i) => pkg(i)), edges: all.map(([s, t]) => edge(s, t)),
    truncated: false, stats: { nodes, edges, unresolved: 0 },
  };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(res))));
  return render(<DependencyGraph instanceId="i1" selection={["pkg:P0"]} mock={false} onSelectNode={() => {}} />);
}

/** Positions React Flow gave the nodes (their wrappers are translated to them). */
const places = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>(".react-flow__node")].map((n) => n.style.transform);

beforeEach(() => { vi.mocked(layoutGraph).mockReset().mockResolvedValue({}); });
afterEach(() => vi.unstubAllGlobals());

test.each([["nodes", 151, 0], ["arrows", 20, 151]])("too many %s: grid without starting ELK, and says so", async (_, n, e) => {
  const { container } = show(n, e);
  expect(await screen.findByText(TOO_BIG)).toBeInTheDocument();
  expect(vi.mocked(layoutGraph).mock.calls.filter(([ns]) => ns.length > 0)).toEqual([]);
  await waitFor(() => expect(new Set(places(container)).size).toBe(n));
});

test("a failed layout places every node in the grid and says so; a later good layout clears it", async () => {
  vi.mocked(layoutGraph).mockImplementation(async (nodes) => { if (nodes.length) throw new Error("elk failed"); return {}; });
  const { container } = show(5, 4);
  expect(await screen.findByText(FAILED)).toBeInTheDocument();
  await waitFor(() => expect(new Set(places(container)).size).toBe(5));
  vi.mocked(layoutGraph).mockResolvedValue({});
  fireEvent.click(screen.getByRole("button", { name: "Layout" }));
  await waitFor(() => expect(screen.queryByText(FAILED)).not.toBeInTheDocument());
});

test("the grid leaves room for user-set sizes", () => {
  const nodes = [pkg(0), pkg(1), pkg(2)];
  const pos = simpleGraphLayout(nodes, { "pkg:P0": { width: 600, height: 300 } });
  expect(pos["pkg:P1"].x - pos["pkg:P0"].x).toBeGreaterThanOrEqual(600);
});

test("the grid keeps a package's assets next to it, even when other package names start the same", () => {
  const asset = (i: number): GraphNode => ({ ...pkg(1), id: `asset:${i}`, kind: "asset" });
  const order = Object.keys(simpleGraphLayout([pkg(10), asset(2), pkg(11), asset(1), pkg(1)]));
  expect(order).toEqual(["pkg:P1", "asset:1", "asset:2", "pkg:P10", "pkg:P11"]);
});
