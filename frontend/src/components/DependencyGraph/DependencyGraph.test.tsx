import { describe, expect, it } from "vitest";
import { render as rtlRender, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import Legend from "./Legend";
import { AssetNode, PackageNode, UnresolvedNode, CoverageBar, assetIcon, ASSET_ICON } from "./GraphNodes";
import { ASSET_TYPES, edgeStyle, evidenceOf } from "./graphStyle";
import type { GraphEdge, GraphNode } from "../../api/graphTypes";

const render = (ui: ReactElement) => rtlRender(<ReactFlowProvider>{ui}</ReactFlowProvider>);
const props = (node: GraphNode) =>
  ({ data: { node, emphasis: "none", dir: "RIGHT" } }) as unknown as Parameters<typeof AssetNode>[0];
const asset = (t: string): GraphNode => ({ id: "asset:1", kind: "asset", label: "svc", package: "P", asset_type: t, expandable: true, expanded: false });
const edge = (o: Partial<GraphEdge>): GraphEdge => ({
  id: "e", source: "a", target: "b", relationship_type: "references", confidence: "server_reported",
  resolution_status: "resolved", discovery_methods: [], count: 1, has_error: false, ...o,
});

describe("Legend", () => {
  it("lists all evidence styles", () => {
    render(<Legend />);
    for (const t of ["Server reported", "Static analysis", "Inferred", "Unresolved", "Extraction error"]) {
      expect(screen.getByText(t)).toBeInTheDocument();
    }
  });
});

describe("edge evidence styling", () => {
  it("never styles inferred like confirmed", () => {
    const conf = edgeStyle(edge({}));
    const inf = edgeStyle(edge({ confidence: "inferred" }));
    expect(conf.strokeDasharray).toBeUndefined();
    expect(inf.strokeDasharray).toBeDefined();
    expect(inf.stroke).not.toBe(conf.stroke);
    expect(edgeStyle(edge({ confidence: "static" })).strokeDasharray).not.toBe(inf.strokeDasharray);
  });
  it("classifies unresolved and error", () => {
    expect(evidenceOf(edge({ resolution_status: "unresolved" }))).toBe("unresolved");
    expect(evidenceOf(edge({ has_error: true }))).toBe("error");
    expect(evidenceOf(edge({ confidence: "static" }))).toBe("static");
  });
});

describe("node rendering", () => {
  it("renders every asset type with an icon and label", () => {
    for (const t of ASSET_TYPES) {
      const { container, unmount } = render(<AssetNode {...props(asset(t))} />);
      expect(container.querySelector("[data-testid=node-asset]")).toHaveAttribute("data-asset-type", t);
      expect(ASSET_ICON[t]).toBeDefined();
      unmount();
    }
    expect(assetIcon("nope")).toBeDefined();
  });
  it("renders package with expand control and coverage", () => {
    const n: GraphNode = { id: "pkg:P", kind: "package", label: "P", package: "P", expandable: true, expanded: false, coverage: 0.5 };
    render(<PackageNode {...props(n)} />);
    expect(screen.getByRole("button", { name: "Expand P" })).toBeInTheDocument();
    expect(screen.getByText("50%")).toBeInTheDocument();
  });
  it("renders unresolved node", () => {
    render(<UnresolvedNode {...props({ id: "unres:x", kind: "unresolved", label: "missing.Svc", package: "", expandable: false, expanded: false })} />);
    expect(screen.getByText("Unresolved reference")).toBeInTheDocument();
  });
  it("coverage bar width follows value", () => {
    render(<CoverageBar value={0.25} />);
    expect(screen.getByTestId("coverage-fill")).toHaveStyle({ width: "25%" });
  });
});

describe("package colour coding", () => {
  it("is deterministic, differs between packages and is shown on nodes and in the legend", async () => {
    const { packageColor } = await import("./graphStyle");
    expect(packageColor("AcmeOrders")).toEqual(packageColor("AcmeOrders"));
    const colours = new Set(["AcmeOrders", "AcmeCore", "Billing", "WmPublic", "acmTemplates"].map((n) => packageColor(n).stripe));
    expect(colours.size).toBeGreaterThanOrEqual(4);
    const { container } = render(<Legend packages={["B", "A", "A"]} />);
    const items = [...container.querySelectorAll("[data-package]")].map((e) => e.getAttribute("data-package"));
    expect(items).toEqual(["A", "B"]);
  });
});

test("graph request hides dependencies inside a package unless the toggle is on", async () => {
  const { fetchGraph } = await import("../../api/graphApi");
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ nodes: [], edges: [], truncated: false, stats: { nodes: 0, edges: 0, unresolved: 0 } }), { status: 200 });
  }));
  const base = { instance_id: "i", level: "entity" as const, seeds: [], direction: "both" as const, depth: 1, expand_packages: [], max_nodes: 10 };
  await fetchGraph({ ...base, filters: {} });
  await fetchGraph({ ...base, filters: { show_intra_package: true } });
  expect((calls[0].filters as Record<string, unknown>).hide_intra_package).toBe(true);
  expect((calls[1].filters as Record<string, unknown>).hide_intra_package).toBe(false);
  expect(calls[1].filters).not.toHaveProperty("show_intra_package");
  vi.unstubAllGlobals();
});

describe("reference packages and related entities", () => {
  const pkg: GraphNode = { id: "pkg:Core", kind: "package", label: "Core", package: "Core", expandable: true, expanded: false };

  it("marks reference packages with a ref badge", () => {
    const view = (reference: boolean) =>
      render(<PackageNode {...(({ data: { node: pkg, emphasis: "none", dir: "RIGHT", reference } }) as unknown as Parameters<typeof PackageNode>[0])} />);
    const a = view(true);
    expect(screen.getByText("ref")).toBeInTheDocument();
    expect(screen.getByTestId("node-package")).toHaveAttribute("data-reference", "true");
    expect(screen.getByTestId("node-package").className).toContain("border-[3px]");
    a.unmount();
    view(false);
    expect(screen.queryByText("ref")).toBeNull();
    expect(screen.getByTestId("node-package")).not.toHaveAttribute("data-reference");
    expect(screen.getByTestId("node-package").className).not.toContain("border-[3px]");
  });

  it("a selected reference package keeps a selection ring on top of the thick border", () => {
    render(<PackageNode {...(({ data: { node: pkg, emphasis: "selected", dir: "RIGHT", reference: true } }) as unknown as Parameters<typeof PackageNode>[0])} />);
    const cls = screen.getByTestId("node-package").className;
    expect(cls).toContain("border-[3px]");
    expect(cls).toContain("ring-2");
  });

  it("the legend explains the thick border", () => {
    render(<Legend />);
    expect(screen.getByText("Thick border: reference package")).toBeInTheDocument();
  });

  it("the chevron reads as open when the package takes part in a related-entities expansion", () => {
    render(<PackageNode {...(({ data: { node: { ...pkg, related_open: true }, emphasis: "none", dir: "RIGHT" } }) as unknown as Parameters<typeof PackageNode>[0])} />);
    expect(screen.getByRole("button", { name: "Collapse Core" })).toBeInTheDocument();
  });

  it("an entity shows on hover which reference entities it relates to", () => {
    const node: GraphNode = {
      ...asset("flow"), related: [
        { direction: "used_by", package: "Ref", label: "callIt", qualified_name: "a.b:callIt", relationship_type: "invokes" },
        { direction: "uses", package: "Ref", label: "doc", qualified_name: "a.docs:Doc", relationship_type: "uses_document" },
      ],
    };
    render(<AssetNode {...props(node)} />);
    const title = screen.getByTestId("node-asset").getAttribute("title") ?? "";
    expect(title).toContain("used by Ref: a.b:callIt (invokes)");
    expect(title).toContain("uses Ref: a.docs:Doc (uses_document)");
  });
});
