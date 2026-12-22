import { afterEach, describe, expect, it, vi } from "vitest";
import { render as rtlRender, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import DependencyGraph from "./index";
import Legend from "./Legend";
import { AssetNode } from "./GraphNodes";
import { referenceAssetIds } from "../../hooks/useGraph";
import type { GraphEdge, GraphNode, GraphResponse } from "../../api/graphTypes";

const asset = (id: string, pkg: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id: `asset:${id}`, kind: "asset", label: id, package: pkg, asset_type: "flow", asset_id: id,
  expandable: true, expanded: false, extraction_status: "ok", ...extra,
});
const pkgNode = (name: string): GraphNode => ({ id: `pkg:${name}`, kind: "package", label: name, package: name, expandable: true, expanded: false });
const edge = (s: string, t: string): GraphEdge => ({
  id: `${s}->${t}`, source: s, target: t, relationship_type: "invokes", confidence: "server_reported",
  resolution_status: "resolved", discovery_methods: [], count: 1, has_error: false,
});
const nodeProps = (node: GraphNode, extra: Record<string, unknown> = {}) =>
  ({ data: { node, emphasis: "none", dir: "RIGHT", ...extra } }) as unknown as Parameters<typeof AssetNode>[0];
const render = (ui: ReactElement) => rtlRender(<ReactFlowProvider>{ui}</ReactFlowProvider>);

function serve(response: GraphResponse) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(response))));
}
const graph = (nodes: GraphNode[], edges: GraphEdge[]): GraphResponse =>
  ({ nodes, edges, truncated: false, stats: { nodes: nodes.length, edges: edges.length, unresolved: 0 } });

afterEach(() => vi.unstubAllGlobals());

describe("reference entities (assets the user added)", () => {
  it("an asset node marked as reference gets the thick border, the ref badge and its own title", () => {
    render(<AssetNode {...nodeProps(asset("a1", "P"), { reference: true })} />);
    const box = screen.getByTestId("node-asset");
    expect(box).toHaveAttribute("data-reference", "true");
    expect(box.className).toContain("border-[3px]");
    expect(screen.getByText("ref")).toHaveAttribute("title", "Reference entity: added to the graph by you");
  });

  it("a selected reference entity keeps a selection ring on top of the thick border", () => {
    render(<AssetNode {...nodeProps(asset("a1", "P"), { reference: true, emphasis: "selected" })} />);
    const cls = screen.getByTestId("node-asset").className;
    expect(cls).toContain("border-[3px]");
    expect(cls).toContain("ring-2");
  });

  it("an asset node that is no reference looks as before", () => {
    render(<AssetNode {...nodeProps(asset("a1", "P"))} />);
    const box = screen.getByTestId("node-asset");
    expect(box).not.toHaveAttribute("data-reference");
    expect(box.className).not.toContain("border-[3px]");
    expect(box.className).toContain("px-2.5 py-1.5");
    expect(screen.queryByText("ref")).toBeNull();
  });

  it("the legend explains reference entities only when the graph has some", () => {
    const { unmount } = render(<Legend />);
    expect(screen.getByText("Thick border: reference package")).toBeInTheDocument();
    expect(screen.queryByText("Thick border: reference entity (added by you)")).toBeNull();
    unmount();
    render(<Legend referenceEntities />);
    expect(screen.getByText("Thick border: reference package")).toBeInTheDocument();
    expect(screen.getByText("Thick border: reference entity (added by you)")).toBeInTheDocument();
  });

  it("reference entity ids are the entity-level seeds only", () => {
    expect([...referenceAssetIds(["a1", "asset:a2"])]).toEqual(["a1", "a2"]);
    expect(referenceAssetIds(["pkg:Core", "ticket:XYZ-1"]).size).toBe(0);
  });

  it("asset view: only the seeded entities are marked, not their dependencies or dependents", async () => {
    serve(graph(
      [asset("seed1", "Orders"), asset("seed2", "Billing"), asset("dep", "Core"), asset("user", "Web")],
      [edge("asset:seed1", "asset:dep"), edge("asset:user", "asset:seed2")],
    ));
    rtlRender(<div style={{ width: 800, height: 600 }}><DependencyGraph selection={["seed1", "seed2"]} instanceId="i1" onSelectNode={() => {}} /></div>);
    await waitFor(() => expect(screen.getAllByTestId("node-asset").length).toBe(4));
    const marked = screen.getAllByTestId("node-asset").filter((n) => n.getAttribute("data-reference") === "true");
    expect(marked.map((n) => n.textContent)).toEqual([expect.stringContaining("seed1"), expect.stringContaining("seed2")]);
    expect(screen.getByText("Thick border: reference entity (added by you)")).toBeInTheDocument();
  });

  it("package view is unaffected: reference packages are marked, their entities are not", async () => {
    serve(graph(
      [{ ...pkgNode("Core"), expanded: true }, pkgNode("Other"), asset("x", "Core"), asset("y", "Other")],
      [edge("pkg:Core", "pkg:Other"), edge("asset:x", "asset:y")],
    ));
    rtlRender(<div style={{ width: 800, height: 600 }}><DependencyGraph selection={["pkg:Core"]} instanceId="i1" onSelectNode={() => {}} /></div>);
    await waitFor(() => expect(screen.getAllByTestId("node-package").length).toBe(2));
    await waitFor(() => expect(screen.getAllByTestId("node-asset").length).toBe(2));
    const pk = screen.getAllByTestId("node-package");
    expect(pk.filter((n) => n.getAttribute("data-reference") === "true").map((n) => n.textContent)).toEqual([expect.stringContaining("Core")]);
    for (const a of screen.getAllByTestId("node-asset")) {
      expect(a).not.toHaveAttribute("data-reference");
      expect(a.className).not.toContain("border-[3px]");
    }
    expect(screen.queryByText("Thick border: reference entity (added by you)")).toBeNull();
  });
});
