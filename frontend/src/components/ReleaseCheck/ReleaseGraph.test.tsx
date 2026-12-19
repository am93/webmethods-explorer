import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { vi } from "vitest";
import type { ReleaseGEdge, ReleaseGNode } from "../../api/releaseTypes";
import ReleaseGraph from "./ReleaseGraph";
import { themeStore } from "../../theme/themeStore";
import { result } from "./testData";

const node = (pkg: string, state: ReleaseGNode["state"], pool: string[] = ["XYZ-1"], findings = 1): ReleaseGNode => ({
  id: `pkg:${pkg}`, package: pkg, role: state === "new" ? "new" : "pool", state, pool_tickets: state === "new" ? [] : pool,
  new_entity_count: state === "dimmed" ? 0 : 1, finding_count: state === "dimmed" ? 0 : findings,
});

const GRAPH = {
  nodes: [
    node("Alpha", "match", ["XYZ-1", "XYZ-2", "XYZ-3", "XYZ-4"], 3),
    node("Idle1", "dimmed"),
    node("Idle2", "dimmed"),
    node("Fresh", "new", [], 2),
  ],
  edges: [
    { source: "pkg:Fresh", target: "pkg:Alpha", kind: "depends_on_pool_entity", count: 2 },
    { source: "pkg:Alpha", target: "pkg:Fresh", kind: "used_by_pool_entity", count: 1 },
  ] as ReleaseGEdge[],
};

function renderGraph(selectedPackage: string | null = null, graph = GRAPH) {
  const onSelect = vi.fn();
  const utils = render(
    <div style={{ width: 900, height: 600 }}>
      <ReleaseGraph result={result([], { graph })} selectedPackage={selectedPackage} onSelectPackage={onSelect} />
    </div>,
  );
  return { onSelect, ...utils };
}

const nodeOf = async (pkg: string) => {
  await waitFor(() => expect(screen.getAllByTestId("release-node").length).toBe(GRAPH.nodes.length));
  return screen.getAllByTestId("release-node").find((n) => n.getAttribute("aria-label")!.startsWith(`Package ${pkg},`))!;
};

test("node states: affected and new packages are enabled buttons, not affected ones are disabled", async () => {
  renderGraph();
  const alpha = await nodeOf("Alpha");
  expect(alpha).toHaveAttribute("data-state", "match");
  expect(alpha).toHaveAttribute("role", "button");
  expect(alpha).toHaveAttribute("tabindex", "0");
  expect(alpha).toHaveAttribute("aria-pressed", "false");
  expect(alpha).not.toHaveAttribute("aria-disabled");
  expect(alpha).toHaveClass("border-accent", "cursor-pointer");
  expect(alpha.getAttribute("aria-label")).toMatch(/affected by the new ticket, 3 findings, pool tickets XYZ-1, XYZ-2, XYZ-3, XYZ-4/);

  const idle = await nodeOf("Idle1");
  expect(idle).toHaveAttribute("data-state", "dimmed");
  expect(idle).toHaveAttribute("aria-disabled", "true");
  expect(idle).not.toHaveAttribute("tabindex");
  expect(idle).not.toHaveAttribute("aria-pressed");
  expect(idle).toHaveClass("cursor-default");
  expect(idle.className).not.toMatch(/hover:/);
  expect(idle.style.opacity).toBe(themeStore.getState().theme.tokens.dimOpacity); // the theme's dim opacity token

  const fresh = await nodeOf("Fresh");
  expect(fresh).toHaveAttribute("data-state", "new");
  expect(fresh).toHaveClass("border-dashed");
  expect(fresh).toHaveAttribute("tabindex", "0");
  expect(within(fresh).getByText("New ticket only")).toBeInTheDocument();
});

test("a node shows at most 3 pool ticket chips plus '+n' and the finding count badge", async () => {
  renderGraph();
  const alpha = await nodeOf("Alpha");
  for (const t of ["XYZ-1", "XYZ-2", "XYZ-3"]) expect(within(alpha).getByText(t)).toBeInTheDocument();
  expect(within(alpha).queryByText("XYZ-4")).toBeNull();
  expect(within(alpha).getByText("+1")).toHaveAttribute("title", "XYZ-1, XYZ-2, XYZ-3, XYZ-4");
  expect(within(alpha).getByTestId("finding-badge")).toHaveTextContent("3");
  expect(within(await nodeOf("Idle1")).queryByTestId("finding-badge")).toBeNull();
});

test("clicking selects affected/new packages only; a second click or the pane clears", async () => {
  const { onSelect, rerender } = renderGraph();
  fireEvent.click(await nodeOf("Idle1"));
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(await nodeOf("Alpha"));
  expect(onSelect).toHaveBeenLastCalledWith("Alpha");
  fireEvent.click(await nodeOf("Fresh"));
  expect(onSelect).toHaveBeenLastCalledWith("Fresh");

  rerender(
    <div style={{ width: 900, height: 600 }}>
      <ReleaseGraph result={result([], { graph: GRAPH })} selectedPackage="Alpha" onSelectPackage={onSelect} />
    </div>,
  );
  const alpha = await nodeOf("Alpha");
  expect(alpha).toHaveAttribute("aria-pressed", "true");
  expect(alpha).toHaveAttribute("data-selected", "true");
  expect(alpha).toHaveClass("ring-2");
  fireEvent.click(alpha);
  expect(onSelect).toHaveBeenLastCalledWith(null);
  onSelect.mockClear();
  fireEvent.click(document.querySelector(".react-flow__pane")!);
  expect(onSelect).toHaveBeenLastCalledWith(null);
});

test("keyboard: Enter and Space select an enabled node; a not affected node ignores them", async () => {
  const { onSelect } = renderGraph();
  fireEvent.keyDown(await nodeOf("Alpha"), { key: "Enter" });
  expect(onSelect).toHaveBeenLastCalledWith("Alpha");
  fireEvent.keyDown(await nodeOf("Fresh"), { key: " " });
  expect(onSelect).toHaveBeenLastCalledWith("Fresh");
  onSelect.mockClear();
  fireEvent.keyDown(await nodeOf("Idle2"), { key: "Enter" });
  expect(onSelect).not.toHaveBeenCalled();
});

test("dimmed and other nodes: React Flow's own node wrappers are not focusable", async () => {
  renderGraph();
  await nodeOf("Alpha");
  for (const w of document.querySelectorAll(".react-flow__node")) expect(w).not.toHaveAttribute("tabindex", "0");
});

test("the legend names the three states and both edge directions", async () => {
  renderGraph();
  const legend = screen.getByRole("group", { name: "Release graph legend" });
  for (const t of ["Affected by the new ticket", "Not affected", "New ticket package", "New ticket uses pool package", "Pool package uses new ticket"]) {
    expect(within(legend).getByText(t)).toBeInTheDocument();
  }
  expect(legend.querySelector('[data-legend-edge="used_by"] line')).toHaveAttribute("stroke-dasharray", "6 4");
  expect(legend.querySelector('[data-legend-edge="depends_on"] line')).not.toHaveAttribute("stroke-dasharray");
});

test("no pool packages: a clear message instead of an empty canvas", () => {
  renderGraph(null, { nodes: [], edges: [] });
  expect(screen.getByRole("status")).toHaveTextContent(/No pool packages to show/);
  expect(screen.queryByTestId("release-graph")).toBeNull();
});

test("tab order follows the layout: connected packages first, then the grid (affected, new, not affected)", async () => {
  const graph = {
    nodes: [node("Zulu", "dimmed"), node("Solo", "match"), node("Alpha", "match"), node("Fresh", "new", [], 2), node("Able", "dimmed")],
    edges: [{ source: "pkg:Fresh", target: "pkg:Alpha", kind: "depends_on_pool_entity", count: 2 }] as ReleaseGEdge[],
  };
  renderGraph(null, graph);
  await waitFor(() => expect(screen.getAllByTestId("release-node")).toHaveLength(5));
  const order = screen.getAllByTestId("release-node").map((n) => n.getAttribute("aria-label")!.split(",")[0]);
  expect(order).toEqual(["Package Fresh", "Package Alpha", "Package Solo", "Package Able", "Package Zulu"]);
});

test("focus and selection look different; React Flow's move/delete hints are replaced", async () => {
  renderGraph("Alpha");
  const alpha = await nodeOf("Alpha");
  expect(alpha).toHaveClass("ring-2", "focus-visible:outline-dashed", "focus-visible:outline-offset-4");
  expect(document.body.textContent).not.toMatch(/move the node|remove it/);
  expect(document.body.textContent).toMatch(/press Enter or Space to show their findings in the list/);
});
