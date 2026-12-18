import { expect, test } from "vitest";
import type { GraphEdge, GraphNode } from "../../api/graphTypes";
import { withStructuralEdges } from "./structure";

const pkg = (name: string): GraphNode => ({ id: `pkg:${name}`, kind: "package", label: name, package: name, expandable: true, expanded: false });
const asset = (id: string, p: string): GraphNode => ({ id, kind: "asset", label: id, package: p, asset_id: id, expandable: false, expanded: false });

test("a package with shown entities is connected to each of them, and to its reference", () => {
  const nodes = [pkg("R"), pkg("Q"), asset("a1", "Q"), asset("a2", "Q"), asset("z", "Other")];
  const out = withStructuralEdges(nodes, [], [{ anchor: "R", package: "Q", direction: "outgoing" }]);
  expect(out.filter((e) => e.synthetic === "member").map((e) => [e.source, e.target])).toEqual([["pkg:Q", "a1"], ["pkg:Q", "a2"]]);
  expect(out.filter((e) => e.synthetic === "link").map((e) => [e.source, e.target])).toEqual([["pkg:R", "pkg:Q"]]);
});

test("incoming expansion links the related package TO the reference; an existing edge is not duplicated", () => {
  const nodes = [pkg("R"), pkg("Q"), asset("a1", "Q")];
  const incoming = withStructuralEdges(nodes, [], [{ anchor: "R", package: "Q", direction: "incoming" }]);
  expect(incoming.find((e) => e.synthetic === "link")).toMatchObject({ source: "pkg:Q", target: "pkg:R" });
  const real = { id: "e", source: "pkg:R", target: "pkg:Q" } as GraphEdge;
  const out = withStructuralEdges(nodes, [real], [{ anchor: "R", package: "Q", direction: "outgoing" }]);
  expect(out.filter((e) => e.synthetic === "link")).toHaveLength(0);
});
