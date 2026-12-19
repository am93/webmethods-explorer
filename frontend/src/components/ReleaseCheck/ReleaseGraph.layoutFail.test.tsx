import { render, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import type { ReleaseGEdge, ReleaseGNode } from "../../api/releaseTypes";
import ReleaseGraph from "./ReleaseGraph";
import { result } from "./testData";

// ELK fails: the graph must fall back to a simple layout instead of an empty canvas (and no unhandled rejection).
vi.mock("./graphLayout", async (orig) => ({
  ...(await orig<typeof import("./graphLayout")>()),
  layoutReleaseGraph: vi.fn(() => Promise.reject(new Error("elk failed"))),
}));

const node = (pkg: string, state: ReleaseGNode["state"]): ReleaseGNode => ({
  id: `pkg:${pkg}`, package: pkg, role: state === "new" ? "new" : "pool", state, pool_tickets: state === "new" ? [] : ["XYZ-1"],
  new_entity_count: state === "dimmed" ? 0 : 1, finding_count: state === "dimmed" ? 0 : 1,
});

test("a failed graph layout shows every package in a simple layout and says so", async () => {
  const graph = {
    nodes: [node("Alpha", "match"), node("Idle", "dimmed"), node("Fresh", "new")],
    edges: [{ source: "pkg:Fresh", target: "pkg:Alpha", kind: "depends_on_pool_entity", count: 1 }] as ReleaseGEdge[],
  };
  render(
    <div style={{ width: 900, height: 600 }}>
      <ReleaseGraph result={result([], { graph })} selectedPackage={null} onSelectPackage={() => {}} />
    </div>,
  );
  expect(await screen.findByText("Graph layout failed - showing a simple layout")).toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByTestId("release-node")).toHaveLength(3));
});
