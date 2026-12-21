import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import { MOCK_SHAS, mockGitApi } from "../mockGit";
import { randomEdges, syntheticChanges } from "./fixture";
import ChangesGraph from "./index";
import * as layout from "./layout";
import { buildModel } from "./model";

// Spy on the ELK layout (still running the real one), to see that large graphs never start it.
vi.mock("./layout", async (orig) => {
  const real = await orig<typeof import("./layout")>();
  return { ...real, layoutChanges: vi.fn(real.layoutChanges) };
});

/** 2000 entities (the backend's entity cap) in 40 packages; 1960 edges inside the packages (none between them). */
const big = (() => {
  const c = syntheticChanges(40, 50);
  const chain: [string, string][] = [];
  for (const p of c.packages) for (let i = 1; i < p.entities.length; i++) chain.push([p.entities[i - 1], p.entities[i]]);
  return syntheticChanges(40, 50, chain);
})();
/** The same entities with 1500 random edges (most of them between packages). */
const tangled = syntheticChanges(40, 50, randomEdges(big, 1500));

afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

test("size guard: small models fit ELK, 2000 entities or many arrows do not", () => {
  const closed = buildModel(big, "package", new Set());
  expect(closed.nodes).toHaveLength(40);
  expect(closed.edges).toHaveLength(0);
  expect(layout.fitsElk(closed.nodes, closed.edges)).toBe(true);
  // 40 closed packages, but hundreds of package edges: too many arrows for ELK
  const knot = buildModel(tangled, "package", new Set());
  expect(knot.edges.length).toBeGreaterThan(layout.ELK_MAX_EDGES);
  expect(layout.fitsElk(knot.nodes, knot.edges)).toBe(false);
  const open = buildModel(big, "entity", new Set());
  expect(open.nodes).toHaveLength(2040);
  expect(layout.fitsElk(open.nodes, open.edges)).toBe(false);
  const two = buildModel(big, "package", new Set(["Pkg000"]));
  expect(two.nodes).toHaveLength(90);
  expect(two.edges).toHaveLength(49);
  expect(layout.fitsElk(two.nodes, two.edges)).toBe(true);
});

test("the simple layout of 2000 entities is fast and keeps entities inside their package", () => {
  const m = buildModel(big, "entity", new Set());
  const t = performance.now();
  const lay = layout.simpleChangeLayout(m.nodes);
  // Linear time: well under a second locally; the bound is only a very loose guard against a quadratic regression.
  expect(performance.now() - t).toBeLessThan(2500);
  expect(lay.order).toHaveLength(m.nodes.length);
  for (const n of m.nodes.filter((x) => x.parent)) {
    expect(lay.pos[n.id].x + lay.size[n.id].width).toBeLessThanOrEqual(lay.size[n.parent!].width);
    expect(lay.pos[n.id].y + lay.size[n.id].height).toBeLessThanOrEqual(lay.size[n.parent!].height);
  }
  // a package with 50 entities is a grid, not a 50-row column
  expect(lay.size["pkg:Pkg000"].height).toBeLessThan(50 * 46);
});

test("By entity above the size guard uses the simple layout without starting ELK", async () => {
  // Small enough to render quickly in jsdom on slow CI runners (the 2000-entity case is covered by the pure tests
  // above), large enough to pass the guard: 4 packages x 40 entities = 164 boxes > ELK_MAX_NODES.
  const chain: [string, string][] = [];
  const base = syntheticChanges(4, 40);
  for (const p of base.packages) for (let i = 1; i < p.entities.length; i++) chain.push([p.entities[i - 1], p.entities[i]]);
  const data = syntheticChanges(4, 40, chain);
  const open = buildModel(data, "entity", new Set());
  expect(open.nodes.length).toBeGreaterThan(layout.ELK_MAX_NODES);
  expect(layout.fitsElk(open.nodes, open.edges)).toBe(false);

  window.history.replaceState(null, "", "/?mockGit=1");
  const status = await mockGitApi.status("i");
  vi.spyOn(mockGitApi, "changes").mockResolvedValue(data);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <div style={{ width: 1000, height: 700 }}>
        <ChangesGraph instanceId="i" selection={{ kind: "commit", sha: MOCK_SHAS.c1 }} status={status} />
      </div>
    </QueryClientProvider>,
  );
  // 4 closed packages: the ELK layout runs once.
  await waitFor(() => expect(layout.layoutChanges).toHaveBeenCalledTimes(1), { timeout: 10_000 });
  await waitFor(() => expect(screen.getAllByTestId("change-package")).toHaveLength(4), { timeout: 10_000 });
  vi.mocked(layout.layoutChanges).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "By entity" }));
  expect(await screen.findByText(/164 boxes and 156 arrows: shown in a simple grid/, undefined, { timeout: 10_000 })).toBeInTheDocument();
  expect(layout.layoutChanges).not.toHaveBeenCalled();
}, 30_000);

test("quick toggles start one ELK layout, not one per click", async () => {
  window.history.replaceState(null, "", "/?mockGit=1");
  const status = await mockGitApi.status("i");
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <div style={{ width: 1000, height: 700 }}>
        <ChangesGraph instanceId="i" selection={{ kind: "range", anchor: MOCK_SHAS.c5, head: MOCK_SHAS.c1 }} status={status} />
      </div>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getAllByTestId("change-package")).toHaveLength(3), { timeout: 10_000 });
  vi.mocked(layout.layoutChanges).mockClear();
  for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole("button", { name: i % 2 ? "By package" : "By entity" }));
  await waitFor(() => expect(screen.getAllByTestId("change-entity")).toHaveLength(6), { timeout: 10_000 });
  expect(layout.layoutChanges).toHaveBeenCalledTimes(1);
}, 30_000);
