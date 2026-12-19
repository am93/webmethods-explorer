import { mockReleaseApi, resetMockRelease } from "./mockRelease";

afterEach(() => resetMockRelease());

test("?mockRelease=1: XYZ-1234 against the initial pool shows every graph state and both edge directions", async () => {
  resetMockRelease();
  const r = await mockReleaseApi.check("x", "XYZ-1234");
  const states = (s: string) => r.graph.nodes.filter((n) => n.state === s).map((n) => n.package);
  expect(states("match").length).toBeGreaterThanOrEqual(2);
  expect(states("dimmed").length).toBeGreaterThanOrEqual(5);
  expect(states("new")).toEqual(["NotifyPkg"]);
  expect(r.graph.nodes.find((n) => n.state === "new")?.role).toBe("new");
  expect(r.graph.nodes.some((n) => n.pool_tickets.length > 3)).toBe(true); // "+n" chip
  for (const n of r.graph.nodes.filter((x) => x.state === "dimmed")) expect(n.finding_count).toBe(0);
  const kinds = new Set(r.graph.edges.map((e) => e.kind.split("_pool")[0]));
  expect(kinds).toEqual(new Set(["depends_on", "used_by"]));
  const ids = new Set(r.graph.nodes.map((n) => n.id));
  for (const e of r.graph.edges) expect(ids.has(e.source) && ids.has(e.target)).toBe(true);
  // a package pair with edges both ways (NotifyPkg uses BillingPkg, BillingPkg uses NotifyPkg)
  const has = (a: string, b: string) => r.graph.edges.some((e) => e.source === `pkg:${a}` && e.target === `pkg:${b}`);
  expect(has("NotifyPkg", "BillingPkg") && has("BillingPkg", "NotifyPkg")).toBe(true);
  // dimmed packages take part in no edge
  const dimmed = new Set(r.graph.nodes.filter((n) => n.state === "dimmed").map((n) => n.id));
  expect(r.graph.edges.some((e) => dimmed.has(e.source) || dimmed.has(e.target))).toBe(false);
});

test("?mockRelease=1 follows the backend contract: one finding per entity, shared_* findings have no other end", async () => {
  resetMockRelease();
  const r = await mockReleaseApi.check("x", "XYZ-1234");
  for (const f of r.findings.filter((x) => x.kind === "shared_entity")) expect(f.other).toBeNull();
  const withDep = new Set(r.findings.filter((f) => !f.kind.startsWith("shared")).map((f) => f.entity.id));
  for (const f of r.findings.filter((x) => x.kind === "shared_package")) {
    expect(f.other).toBeNull();
    expect(withDep.has(f.entity.id)).toBe(false);
  }
  expect(r.summary.total).toBe(r.findings.length);
  expect(r.summary.shared_package).toBe(1);
});
