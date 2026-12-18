import { expect, test } from "vitest";
import type { GraphEdge, GraphNode } from "../../api/graphTypes";
import { withStructuralEdges } from "./structure";

const pkg = (name: string): GraphNode => ({ id: `pkg:${name}`, kind: "package", label: name, package: name, expandable: true, expanded: false });
const asset = (id: string, p: string): GraphNode => ({ id, kind: "asset", label: id, package: p, asset_id: id, expandable: false, expanded: false });

test("shown entities connect: package -> entity -> reference; no direct reference-package link", () => {
  const a1 = { ...asset("a1", "Q"), related: [{ direction: "uses" as const, package: "R", label: "r1", qualified_name: "r:1", relationship_type: "invokes" }] };
  const a2 = { ...asset("a2", "Q"), related: [{ direction: "used_by" as const, package: "R", label: "r2", qualified_name: "r:2", relationship_type: "invokes" }] };
  const nodes = [pkg("R"), pkg("Q"), a1, a2, asset("z", "Other")];
  const out = withStructuralEdges(nodes, [], [{ anchor: "R", package: "Q", direction: "outgoing" }]);
  expect(out.filter((e) => e.synthetic === "member").map((e) => [e.source, e.target])).toEqual([["pkg:Q", "a1"], ["pkg:Q", "a2"]]);
  expect(out.filter((e) => e.synthetic === "link").map((e) => [e.source, e.target])).toEqual([["a1", "pkg:R"], ["pkg:R", "a2"]]);
  expect(out.some((e) => e.source === "pkg:R" && e.target === "pkg:Q")).toBe(false);
});

test("a package without shown entities is linked to the reference directly, in the right direction", () => {
  const nodes = [pkg("R"), pkg("Q")];
  const out = withStructuralEdges(nodes, [], [{ anchor: "R", package: "Q", direction: "incoming" }]);
  expect(out.find((e) => e.synthetic === "link")).toMatchObject({ source: "pkg:Q", target: "pkg:R" });
  const real = { id: "e", source: "pkg:R", target: "pkg:Q" } as GraphEdge;
  const again = withStructuralEdges(nodes, [real], [{ anchor: "R", package: "Q", direction: "outgoing" }]);
  expect(again.filter((e) => e.synthetic === "link")).toHaveLength(0);
});
