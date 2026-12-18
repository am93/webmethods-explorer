import { expect, test } from "vitest";
import type { GraphNode } from "../../api/graphTypes";
import { fitWidth, MAX_W, MIN_W } from "./textFit";

const pkg = (label: string, extra: Partial<GraphNode> = {}): GraphNode =>
  ({ id: `pkg:${label}`, kind: "package", label, package: label, expandable: false, expanded: false, ...extra });

test("longer titles get wider nodes, within the minimum and maximum", () => {
  expect(fitWidth(pkg("A"))).toBe(MIN_W);
  expect(fitWidth(pkg("NlbCoreKlikProIntegrationAdapters"))).toBeGreaterThan(fitWidth(pkg("NlbCore")));
  expect(fitWidth(pkg("X".repeat(500)))).toBe(MAX_W);
});

test("room is reserved for the reference badge and the expand chevron", () => {
  const plain = fitWidth(pkg("NlbAdapterUnicaPackage"));
  expect(fitWidth(pkg("NlbAdapterUnicaPackage", { expandable: true }), { reference: true })).toBeGreaterThan(plain);
});
