import { expect, test } from "vitest";
import type { GraphNode } from "../../api/graphTypes";
import { fitWidth, MAX_W, MIN_W } from "./textFit";

const pkg = (label: string, extra: Partial<GraphNode> = {}): GraphNode =>
  ({ id: `pkg:${label}`, kind: "package", label, package: label, expandable: false, expanded: false, ...extra });

test("longer titles get wider nodes, within the minimum and maximum", () => {
  expect(fitWidth(pkg("A"))).toBe(MIN_W);
  expect(fitWidth(pkg("AcmCoreLinkProIntegrationAdapters"))).toBeGreaterThan(fitWidth(pkg("AcmCore")));
  expect(fitWidth(pkg("X".repeat(500)))).toBe(MAX_W);
});

test("room is reserved for the reference badge and the expand chevron", () => {
  const plain = fitWidth(pkg("AcmAdapterOrbitPackage"));
  expect(fitWidth(pkg("AcmAdapterOrbitPackage", { expandable: true }), { reference: true })).toBeGreaterThan(plain);
});

test("a reference entity gets room for its badge; other entities and packages are unchanged by the option", () => {
  const a: GraphNode = { id: "asset:x", kind: "asset", label: "processCustomerOrderRequest", package: "P", asset_type: "flow",
    asset_id: "x", expandable: true, expanded: false, extraction_status: "ok" };
  // short subtitle so the title row decides the width
  expect(fitWidth(a, { reference: true })).toBeGreaterThan(fitWidth(a));
  expect(fitWidth(a, { reference: false })).toBe(fitWidth(a));
  expect(fitWidth(pkg("AcmAdapterOrbitPackage"), { reference: false })).toBe(fitWidth(pkg("AcmAdapterOrbitPackage")));
});
