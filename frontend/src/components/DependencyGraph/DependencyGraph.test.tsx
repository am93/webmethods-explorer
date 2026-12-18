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
    const colours = new Set(["AcmeOrders", "AcmeCore", "Billing", "WmPublic", "nlbTemplates"].map((n) => packageColor(n).stripe));
    expect(colours.size).toBeGreaterThanOrEqual(4);
    const { container } = render(<Legend packages={["B", "A", "A"]} />);
    const items = [...container.querySelectorAll("[data-package]")].map((e) => e.getAttribute("data-package"));
    expect(items).toEqual(["A", "B"]);
  });
});
