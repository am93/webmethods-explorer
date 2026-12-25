import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import type { GitStatusOut } from "../../../api/gitTypes";
import type { CommitSelection } from "../../../stores/gitStore";
import { selectionStore } from "../../../stores/selectionStore";
import { viewStore } from "../../ReleaseCheck/viewStore";
import { MOCK_SHAS, mockGitApi } from "../mockGit";
import ChangesGraph from "./index";
import { absoluteRect, layoutBounds, layoutChanges, simpleChangeLayout, viewportFor } from "./layout";
import { buildModel, edgeTitle, mergedWarnings, packageSummary } from "./model";
import { syntheticChanges } from "./fixture";

const S = MOCK_SHAS;
const commit = (sha: string): CommitSelection => ({ kind: "commit", sha });
const range = (anchor: string, head: string): CommitSelection => ({ kind: "range", anchor, head });

let status: GitStatusOut;
beforeAll(async () => { status = await mockGitApi.status("i"); });
beforeEach(() => {
  window.history.replaceState(null, "", "/?mockGit=1");
  viewStore.reset();
  selectionStore.reset();
});
afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

function renderGraph(selection: CommitSelection) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (sel: CommitSelection) => (
    <QueryClientProvider client={client}>
      <div style={{ width: 1000, height: 700 }}>
        <ChangesGraph instanceId="i" selection={sel} status={status} />
      </div>
    </QueryClientProvider>
  );
  const utils = render(ui(selection));
  return { ...utils, select: (sel: CommitSelection) => utils.rerender(ui(sel)) };
}

const graphNode = async (name: RegExp) => {
  const graph = await screen.findByTestId("changes-graph");
  return waitFor(() => within(graph).getByRole("button", { name }));
};

describe("model", () => {
  test("with every package closed the edges equal the response's package edges", async () => {
    const cases: [string | undefined, string][] = [[undefined, S.c1], [undefined, S.c2], [S.c5, S.c1], [S.merge, S.c1], [S.c3, S.c2]];
    for (const [from, to] of cases) {
      const ch = await mockGitApi.changes("i", { from, to });
      const m = buildModel(ch, "package", new Set());
      expect(m.edges.map((e) => [e.id, e.pairs])).toEqual(ch.package_edges.map((e) => [e.id, e.count]));
      expect(m.nodes.every((n) => n.kind === "package")).toBe(true);
    }
  });

  test("an open package shows its entities; edges go to the visible node, self-loops are dropped", async () => {
    const ch = await mockGitApi.changes("i", { from: S.c5, to: S.c1 });
    const m = buildModel(ch, "package", new Set(["CommonPkg"]));
    const common = m.nodes.filter((n) => n.parent === "pkg:CommonPkg").map((n) => n.id);
    expect(common).toEqual(["ent:CommonPkg/common.util:logEvent"]);
    // OrderPkg is closed: createOrder and cancelOrder both invoke logEvent -> one edge with 2 entity pairs.
    const e = m.edges.find((x) => x.target === "ent:CommonPkg/common.util:logEvent")!;
    expect(e).toMatchObject({ source: "pkg:OrderPkg", pairs: 2, rows: 2, entityLevel: false, relationship_types: ["invokes"] });
    expect(edgeTitle(e)).toBe("OrderPkg uses common.util:logEvent (invokes): 2 entity dependencies");
    // cancelOrder -> createOrder (same package, closed) is not drawn.
    expect(m.edges.some((x) => x.source === x.target)).toBe(false);

    const all = buildModel(ch, "entity", new Set());
    expect(all.nodes.filter((n) => n.kind === "entity")).toHaveLength(ch.entities.length);
    expect(all.edges.map((x) => x.id).sort()).toEqual(ch.entity_edges.map((x) => x.id).sort());
    expect(all.edges.every((x) => x.entityLevel)).toBe(true);
  });

  test("a package without returned entities never opens; summaries and warnings", async () => {
    const ch = await mockGitApi.changes("i", { to: S.c4 }); // CommonPkg: formatDate renamed away only
    const m = buildModel(ch, "entity", new Set(["CommonPkg"]));
    expect(m.nodes.find((n) => n.id === "pkg:CommonPkg")!.expanded).toBe(false);
    expect(packageSummary(ch.packages.find((p) => p.name === "CommonPkg")!)).toBe("Modified · 1 renamed away");
    const withStatus = mergedWarnings(ch, { ...status, warnings: [{ code: "shallow", message: "Shallow clone" }, ch.warnings[0]] });
    expect(withStatus.map((w) => w.code)).toEqual(["scan_may_be_stale", "shallow"]);
  });
});

test("model: edges between an open and a closed package, both directions", () => {
  const a = (i: number) => `ent:Pkg000/ns0:svc000${i}`;
  const b = (i: number) => `ent:Pkg001/ns1:svc000${i}`;
  const ch = syntheticChanges(2, 2, [[a(0), b(0)], [a(1), b(0)], [b(1), a(0)], [b(0), b(1)]]);
  const m = buildModel(ch, "package", new Set(["Pkg000"]));
  const ids = m.edges.map((e) => `${e.id} ${e.pairs}`).sort();
  // open -> closed: one edge per open entity; closed -> open: the closed package to the entity; inside the closed
  // package: nothing.
  expect(ids).toEqual([`${a(0)}->pkg:Pkg001 1`, `${a(1)}->pkg:Pkg001 1`, `pkg:Pkg001->${a(0)} 1`]);
  expect(m.edges.every((e) => !e.entityLevel)).toBe(true);
  const other = buildModel(ch, "package", new Set(["Pkg001"]));
  expect(other.edges.map((e) => `${e.id} ${e.pairs}`).sort()).toEqual([
    `${b(0)}->${b(1)} 1`, `${b(1)}->pkg:Pkg000 1`, `pkg:Pkg000->${b(0)} 2`,
  ]);
});

describe("layout", () => {
  test("open packages hold their entities (parent-relative), routes are absolute, unlinked packages go below", async () => {
    const ch = await mockGitApi.changes("i", { from: S.c5, to: S.c1 });
    const m = buildModel(ch, "package", new Set(["CommonPkg"]));
    const lay = await layoutChanges(m.nodes, m.edges);
    const ent = "ent:CommonPkg/common.util:logEvent";
    expect(lay.order.indexOf("pkg:CommonPkg")).toBeLessThan(lay.order.indexOf(ent));
    const parent = lay.size["pkg:CommonPkg"];
    const child = lay.pos[ent];
    expect(child.y).toBeGreaterThanOrEqual(36); // below the title row
    expect(child.x + lay.size[ent].width).toBeLessThanOrEqual(parent.width);
    const abs = absoluteRect(lay, ent, "pkg:CommonPkg")!;
    const route = lay.routes[`pkg:OrderPkg->${ent}`];
    expect(route.points.at(-1)!.x).toBeCloseTo(abs.x, 0);
    expect(new Set(lay.order).size).toBe(m.nodes.length);
    expect(layoutBounds(lay, ["pkg:OrderPkg", "pkg:CommonPkg", "pkg:DbAdapterPkg"])).not.toBeNull();
  });

  test("the fallback stacks entities inside their package; the viewport centres a box", () => {
    return mockGitApi.changes("i", { from: S.c5, to: S.c1 }).then((ch) => {
      const m = buildModel(ch, "entity", new Set());
      const lay = simpleChangeLayout(m.nodes);
      for (const n of m.nodes.filter((x) => x.parent)) {
        expect(lay.pos[n.id].x + lay.size[n.id].width).toBeLessThanOrEqual(lay.size[n.parent!].width);
      }
      const v = viewportFor({ x: 100, y: 50, width: 200, height: 100 }, 1000, 500, 0, 1.2);
      expect(v.zoom).toBe(1.2);
      expect(v.x + 200 * v.zoom).toBeCloseTo(500); // centre x maps to the pane centre
      expect(viewportFor({ x: 0, y: 0, width: 4000, height: 100 }, 1000, 500, 0, 1.2).zoom).toBe(0.25);
    });
  });
});

describe("ChangesGraph", () => {
  test("package view: banner, warnings, packages closed; Enter opens a package and shows its entities", async () => {
    renderGraph(commit(S.c1));
    expect(await screen.findByText(/2 packages, 2 entities, 4 files changed/)).toBeInTheDocument();
    expect(screen.getByText(/Dependencies are taken from the last scan, not from the selected commit\./)).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Warnings" })).getByText(/dependencies may be out of date/)).toBeInTheDocument();

    const order = await graphNode(/^Package OrderPkg, modified/);
    expect(order).toHaveAttribute("aria-expanded", "false");
    expect(order).toHaveAttribute("tabindex", "0");
    expect(screen.queryAllByTestId("change-entity")).toHaveLength(0);
    expect(screen.getByText(/1 package dependency, 1 entity dependency between changed items/)).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Changes graph legend" })).toBeInTheDocument();

    fireEvent.keyDown(order, { key: "Enter" });
    await waitFor(() => expect(screen.getAllByTestId("change-entity")).toHaveLength(1));
    expect(await graphNode(/^Package OrderPkg, modified/)).toHaveAttribute("aria-expanded", "true");
    expect(await graphNode(/^Entity orders\.api:cancelOrder in OrderPkg, modified/)).toBeInTheDocument();

    fireEvent.doubleClick(await graphNode(/^Package OrderPkg, modified/));
    await waitFor(() => expect(screen.queryAllByTestId("change-entity")).toHaveLength(0));
  });

  test("By entity shows every changed entity inside its package; Expand all / Collapse all", async () => {
    renderGraph(range(S.c5, S.c1));
    await graphNode(/^Package OrderPkg/);
    fireEvent.click(screen.getByRole("button", { name: "By entity" }));
    expect(screen.getByRole("button", { name: "By entity" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(screen.getAllByTestId("change-entity")).toHaveLength(6));
    // Ghosts: deleted (legacySubmit) and not scanned (fmtDate) are dashed.
    const ghosts = screen.getAllByTestId("change-entity").filter((n) => n.dataset.ghost).map((n) => n.dataset.state);
    expect(ghosts.sort()).toEqual(["deleted", "renamed"]);
    expect(screen.queryByRole("button", { name: "Expand all" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "By package" }));
    await waitFor(() => expect(screen.queryAllByTestId("change-entity")).toHaveLength(0));
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    await waitFor(() => expect(screen.getAllByTestId("change-entity")).toHaveLength(6));
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    await waitFor(() => expect(screen.queryAllByTestId("change-entity")).toHaveLength(0));
  });

  test("the list: a click on an entity opens its package and selects it; Open in explorer only for scanned ones", async () => {
    renderGraph(range(S.c5, S.c1));
    const list = await screen.findByRole("list", { name: "Changed packages" });
    expect(within(list).getByText(/renamed away/)).toBeInTheDocument();
    expect(within(list).getByText("1 package-level file")).toBeInTheDocument();
    const row = within(list).getByRole("button", { name: /^Entity orders\.api:createOrder in OrderPkg/ });
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-pressed", "true");
    const node = await graphNode(/^Entity orders\.api:createOrder in OrderPkg/);
    await waitFor(() => expect(node).toHaveAttribute("data-selected", "true"));

    // A deleted ghost and an unscanned rename have no asset to open.
    expect(within(list).queryByRole("button", { name: /Open orders\.api:legacySubmit/ })).toBeNull();
    expect(within(list).queryByRole("button", { name: /Open orders\.util:fmtDate/ })).toBeNull();
    viewStore.set("changes");
    fireEvent.click(within(list).getByRole("button", { name: "Open orders.api:createOrder in explorer" }));
    expect(viewStore.get()).toBe("explorer");
    expect(selectionStore.getState().selectedAssetIds).toContain("OrderPkg/orders.api:createOrder");
  });

  test("a click on a graph node selects it and marks its list row; a click on the pane clears", async () => {
    renderGraph(commit(S.c1));
    const node = await graphNode(/^Package CommonPkg/);
    fireEvent.click(node);
    await waitFor(() => expect(node).toHaveAttribute("aria-pressed", "true"));
    const list = screen.getByRole("list", { name: "Changed packages" });
    expect(within(list).getByRole("button", { name: /^Package CommonPkg/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(node);
    await waitFor(() => expect(node).toHaveAttribute("aria-pressed", "false"));
  });

  test("nothing tracked changed: the empty state with the files outside packages", async () => {
    renderGraph(commit(S.docs));
    expect(await screen.findByText("No tracked packages changed in this selection.")).toBeInTheDocument();
    expect(screen.getByText("1 changed file is outside any package")).toBeInTheDocument();
    expect(screen.queryByTestId("changes-graph")).toBeNull();
  });

  test("a new selection replaces the graph; a non-linear range shows its warning", async () => {
    const { select } = renderGraph(commit(S.c3));
    await graphNode(/^Package OrderPkg, modified, 2 changes, 1 package-level file/);
    select(range(S.s1, S.c5));
    expect(await within(await screen.findByRole("list", { name: "Warnings" })).findByText(/not an ancestor/)).toBeInTheDocument();
    await graphNode(/^Package OrderPkg, modified, 1 change/);
  });
  test("truncated results: warnings, the generic truncated line and 'n more not shown' in the list", async () => {
    const base = await mockGitApi.changes("i", { from: S.c5, to: S.c1 });
    const order = base.packages.find((p) => p.name === "OrderPkg")!;
    const data = {
      ...base, truncated: true,
      warnings: [...base.warnings, { code: "too_many_entities", message: "Only the first 2000 changed entities are shown." }],
      packages: base.packages.map((p) => (p === order ? { ...p, entity_count: p.entities.length + 7 } : p)),
    };
    vi.spyOn(mockGitApi, "changes").mockResolvedValue(data);
    renderGraph(commit(S.c1));
    const warnings = await screen.findByRole("list", { name: "Warnings" });
    expect(within(warnings).getByText(/Only the first 2000 changed entities/)).toBeInTheDocument();
    expect(within(warnings).queryByText(/The result was truncated/)).toBeNull(); // the too_many warning says it
    expect(screen.getByText("7 more changed entities not shown (result truncated)")).toBeInTheDocument();

    vi.spyOn(mockGitApi, "changes").mockResolvedValue({ ...base, truncated: true });
    renderGraph(commit(S.c2));
    expect(await screen.findByText("The result was truncated: not every change is shown.")).toBeInTheDocument();
  });

  test("no finished scan: the banner says dependencies cannot be shown", async () => {
    const base = await mockGitApi.changes("i", { to: S.c1 });
    vi.spyOn(mockGitApi, "changes").mockResolvedValue({ ...base, last_scan: null });
    renderGraph(commit(S.c1));
    expect(await screen.findByText(/No finished scan: dependencies cannot be shown/)).toBeInTheDocument();
    expect(screen.queryByText(/Dependencies are taken from the last scan/)).toBeNull();
  });

  test("double-click on a scanned entity or its Open button opens it in the explorer; the legend follows the mode", async () => {
    renderGraph(commit(S.c1));
    const legend = await screen.findByRole("group", { name: "Changes graph legend" });
    expect(within(legend).getByText(/Double-click a package/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "By entity" }));
    await waitFor(() => expect(within(legend).queryByText(/Double-click a package/)).toBeNull());
    expect(within(legend).getByText(/Numbers on arrows: dependencies between the two entities/)).toBeInTheDocument();

    const node = await graphNode(/^Entity orders\.api:cancelOrder/);
    viewStore.set("changes");
    fireEvent.doubleClick(node);
    expect(viewStore.get()).toBe("explorer");
    expect(selectionStore.getState().selectedAssetIds).toEqual(["OrderPkg/orders.api:cancelOrder"]);

    viewStore.set("changes");
    fireEvent.click(node);
    const graph = screen.getByTestId("changes-graph");
    fireEvent.click(await within(graph).findByRole("button", { name: "Open orders.api:cancelOrder in explorer" }));
    expect(viewStore.get()).toBe("explorer");
  });
});
