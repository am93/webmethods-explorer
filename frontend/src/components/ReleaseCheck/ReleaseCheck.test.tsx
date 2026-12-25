import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import ReleaseCheckView from "./index";
import { selectionStore } from "../../stores/selectionStore";
import { viewStore } from "./viewStore";
import { finding, poolOut, result } from "./testData";
import type { ReleaseCheckOut } from "../../api/releaseTypes";

type Call = { method: string; url: string; body: unknown };

/** A fake backend: the pool lives in `pool`; the check answers with `check(ticket)`. */
function backend(initial: [string, number, number][], check: (t: string) => [number, unknown] | Promise<[number, unknown]> = () => [200, result([])]) {
  let pool = [...initial];
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as { tickets: string[] } : undefined;
    calls.push({ method, url, body });
    const ok = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (url.includes("/ticket-pool")) {
      if (method === "PUT") pool = body!.tickets.map((t) => [t, 1, 1]);
      if (method === "POST") pool = [...pool, ...body!.tickets.map((t): [string, number, number] => [t, t === "XYZ-0" ? 0 : 1, 1])];
      if (method === "DELETE") {
        const t = decodeURIComponent(url.split("/").pop()!);
        pool = pool.filter((p) => p[0] !== t);
        return new Response(null, { status: 204 });
      }
      return ok(poolOut(pool));
    }
    if (url.includes("/release-check")) {
      const [s, b] = await check(new URL(url, "http://x").searchParams.get("ticket")!);
      return ok(b, s);
    }
    return ok({ detail: "unexpected" }, 404);
  }));
  return calls;
}

function renderView() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReleaseCheckView />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  selectionStore.reset();
  viewStore.reset();
  act(() => selectionStore.setInstance("i1"));
});
afterEach(() => vi.unstubAllGlobals());

const chipOf = (t: string) => within(screen.getByRole("list", { name: "Pool tickets" })).getByText(t).closest("li")!;
const newTicket = () => screen.getByLabelText("New ticket");
const submit = (t: string) => {
  fireEvent.change(newTicket(), { target: { value: t } });
  fireEvent.submit(newTicket().closest("form")!);
};

test("without an instance it asks to select one", () => {
  act(() => selectionStore.setInstance(null));
  backend([]);
  renderView();
  expect(screen.getByText(/Select an instance/)).toBeInTheDocument();
});

test("empty pool: asks to add tickets first and Check is disabled", async () => {
  backend([]);
  renderView();
  expect(await screen.findByText("Add tickets to the pool first.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Check" })).toBeDisabled();
  expect(screen.getByText("0 tickets")).toBeInTheDocument();
});

test("pasting tickets adds the valid ones (POST) and lists the invalid ones", async () => {
  const calls = backend([["XYZ-1", 3, 2]]);
  renderView();
  await screen.findByText("XYZ-1");
  fireEvent.change(screen.getByLabelText("Tickets to add"), { target: { value: "xyz-2, XYZ-1;foo\nXYZ-0 bar" } });
  fireEvent.click(screen.getByRole("button", { name: /Add to pool/ }));
  expect(await screen.findByText("XYZ-2")).toBeInTheDocument();
  expect(calls.filter((c) => c.method === "POST")).toEqual([{ method: "POST", url: "/api/instances/i1/ticket-pool", body: { tickets: ["XYZ-2", "XYZ-0"] } }]);
  expect(screen.getByRole("alert")).toHaveTextContent("foo, bar");
  expect(screen.getByText(/Already in the pool/)).toHaveTextContent("XYZ-1");
  expect(screen.getByLabelText("Tickets to add")).toHaveValue("foo bar"); // the rejected entries stay to be fixed
  // the ticket without assets carries a warning
  const chip = chipOf("XYZ-0");
  expect(chip).toHaveAttribute("title", "no assets found with this ticket");
  expect(within(chip).getByText(/no assets found/)).toBeInTheDocument();
  expect(chipOf("XYZ-1")).not.toHaveTextContent(/no assets/);
  expect(screen.getByText("3 tickets")).toBeInTheDocument();
});

test("a chip's remove button DELETEs that ticket", async () => {
  const calls = backend([["XYZ-1", 1, 1], ["XYZ-2", 1, 1]]);
  renderView();
  fireEvent.click(await screen.findByRole("button", { name: "Remove XYZ-1" }));
  await vi.waitFor(() => expect(screen.queryByText("XYZ-1")).toBeNull());
  expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/api/instances/i1/ticket-pool/XYZ-1"]);
});

test("Clear pool asks inline, Cancel keeps it, Clear PUTs an empty pool", async () => {
  const calls = backend([["XYZ-1", 1, 1]]);
  renderView();
  await screen.findByText("XYZ-1");
  fireEvent.click(screen.getByRole("button", { name: /Clear pool/ }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(calls.some((c) => c.method === "PUT")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: /Clear pool/ }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Clear" }));
  expect(await screen.findByText("Add tickets to the pool first.")).toBeInTheDocument();
  expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ tickets: [] });
});

test("the new ticket is validated client side; blank or invalid is never sent", async () => {
  const calls = backend([["XYZ-1", 1, 1]]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("   ");
  expect(screen.getByRole("alert")).toHaveTextContent(/Enter a ticket/);
  submit("XYZ 12");
  expect(screen.getByRole("alert")).toHaveTextContent(/not a ticket/);
  expect(calls.some((c) => c.url.includes("release-check"))).toBe(false);
});

test("Check (Enter) shows the summary, warnings, truncation notice and the grouped list", async () => {
  const findings = [finding("shared_entity", "Alpha", "a:a", ["Alpha", "a:a"]), finding("depends_on_pool_entity", "Alpha", "a:b", ["Pool", "p:x"])];
  const calls = backend([["XYZ-1", 1, 1], ["XYZ-2", 1, 1]], () => [200, result(findings, { warnings: ["2 unresolved references of the new ticket were not checked"], truncated: true })]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("new-1");
  expect(newTicket()).toHaveValue("NEW-1");
  expect(await screen.findByText(/2 findings: 1 shared entity, 1 dependency; 2 of 4 pool packages affected/)).toBeInTheDocument();
  expect(calls.filter((c) => c.url.includes("release-check")).map((c) => c.url)).toEqual(["/api/instances/i1/release-check?ticket=NEW-1"]);
  expect(within(screen.getByRole("list", { name: "Warnings" })).getByText(/unresolved references/)).toBeInTheDocument();
  expect(screen.getByText(/result was truncated/)).toBeInTheDocument();
  expect(screen.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Graph" })).toBeEnabled();
  expect(screen.queryByText(/comes next/i)).toBeNull();
  expect(screen.getByRole("list", { name: "Same entity changed in both" })).toBeInTheDocument();
  // the result was computed on the current pool: its distinct package count is shown with the pool
  expect(screen.getByText("2 tickets, 4 packages")).toBeInTheDocument();
});

test("no findings: a green 'No relation to the release pool' and no list", async () => {
  backend([["XYZ-1", 1, 1]], () => [200, result([])]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("NEW-1");
  expect(await screen.findByText("No relation to the release pool")).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "List" })).toBeNull();
});

test.each([
  ["no assets carry NEW-1", { warnings: ["no assets carry NEW-1"], summary: { ...result([]).summary, new_ticket_entities: 0, new_ticket_packages: 0 } }, "Nothing to compare: no entity carries NEW-1"],
  ["new ticket is part of the pool", { warnings: ["new ticket is part of the pool"] }, "No findings, but the check is incomplete (see warnings)"],
  ["unresolved references", { warnings: ["3 unresolved references of the new ticket were not checked"] }, "No findings, but the check is incomplete (see warnings)"],
  ["references to the new ticket", { warnings: ["2 unresolved or ambiguous references to the new ticket's entities were not checked"] }, "No findings, but the check is incomplete (see warnings)"],
  ["not fully analysed", { warnings: ["not fully analysed, so calls may be missing: 1 entities of the new ticket, 0 of the pool"] }, "No findings, but the check is incomplete (see warnings)"],
  ["the pool is empty", { warnings: ["the pool is empty"], pool: [] }, "Nothing to compare: the pool is empty"],
] as [string, Partial<ReleaseCheckOut>, string][])("no findings but a warning (%s): no green, a neutral line instead", async (_, extra, text) => {
  backend([["XYZ-1", 1, 1]], () => [200, result([], extra)]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("NEW-1");
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.queryByText("No relation to the release pool")).toBeNull();
  expect(screen.getByText(/Based on change tickets found in node_comment and direct, resolved dependencies only/)).toBeInTheDocument();
});

test("no findings but a pool ticket without assets: no green, a neutral line instead", async () => {
  backend([["XYZ-1", 0, 0], ["XYZ-2", 1, 1]], () => [200, result([])]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("NEW-1");
  expect(await screen.findByText(/No findings, but 1 pool ticket has no assets in this instance/)).toBeInTheDocument();
  expect(screen.queryByText("No relation to the release pool")).toBeNull();
});

test("an API error shows its detail", async () => {
  backend([["XYZ-1", 1, 1]], () => [422, { detail: "Invalid ticket: expected letters" }]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("NEW-1");
  expect(await screen.findByText(/Check failed: Invalid ticket: expected letters/)).toBeInTheDocument();
});

test("changing the instance resets the result; Open in explorer switches view and selects the entity", async () => {
  const r: ReleaseCheckOut = result([finding("depends_on_pool_entity", "Alpha", "a:b", ["Pool", "p:x"])]);
  backend([["XYZ-1", 1, 1]], () => [200, r]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("NEW-1");
  await screen.findByText(/1 finding:/);
  act(() => viewStore.set("release"));
  fireEvent.click(screen.getByRole("button", { name: "Open a:b in explorer" }));
  expect(viewStore.get()).toBe("explorer");
  expect(selectionStore.getState().activeAssetId).toBe("Alpha/a:b");
  act(() => selectionStore.setInstance("i2"));
  await screen.findByText("XYZ-1");
  expect(screen.queryByText(/1 finding:/)).toBeNull();
  expect(screen.getByText(/Enter a new ticket/)).toBeInTheDocument();
});

test("after a pool edit the old result is dimmed and marked until the re-check answers", async () => {
  const f = [finding("depends_on_pool_entity", "Alpha", "a:b", ["Pool", "p:x"])];
  let release: (() => void) | null = null;
  let n = 0;
  const calls = backend([["XYZ-1", 1, 1], ["XYZ-2", 1, 1]], async () => {
    n += 1;
    if (n === 1) return [200, result(f, { pool: ["XYZ-1", "XYZ-2"] })];
    await new Promise<void>((r) => { release = r; });
    return [200, result(f, { pool: ["XYZ-2"] })];
  });
  renderView();
  await screen.findByRole("button", { name: "Remove XYZ-1" });
  submit("NEW-1");
  await screen.findByText(/1 finding:/);
  expect(screen.queryByText(/Re-checking/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Remove XYZ-1" }));
  expect(await screen.findByText("Re-checking against the updated pool…")).toBeInTheDocument();
  expect(screen.getByText(/1 finding:/).closest("[data-stale]")).toHaveClass("opacity-50");
  expect(calls.filter((c) => c.url.includes("release-check"))).toHaveLength(2);
  act(() => release!());
  await vi.waitFor(() => expect(screen.queryByText(/Re-checking/)).toBeNull());
  expect(screen.getByText(/1 finding:/).closest("[data-stale]")).toBeNull();
});

test("a new ticket that is itself in the pool still gets the pool's package count", async () => {
  backend([["XYZ-1", 1, 1], ["NEW-1", 1, 1]], () => [200, result([finding("shared_package", "Alpha", "a:a", null)], { pool: ["XYZ-1"] })]);
  renderView();
  await screen.findByRole("button", { name: "Remove XYZ-1" });
  submit("NEW-1");
  await screen.findByText(/1 finding:/);
  expect(screen.getByText("2 tickets, 3 packages")).toBeInTheDocument();
  expect(screen.queryByText(/Re-checking|pool changed/)).toBeNull();
  // both sub-tabs point at existing panels
  for (const name of ["List", "Graph"]) {
    const id = screen.getByRole("tab", { name }).getAttribute("aria-controls")!;
    expect(document.getElementById(id)).toHaveAttribute("role", "tabpanel");
  }
});

test("Clear pool confirmation: focus on Cancel, Escape cancels, focus returns to Clear pool", async () => {
  backend([["XYZ-1", 1, 1]]);
  renderView();
  await screen.findByRole("button", { name: "Remove XYZ-1" });
  const clear = screen.getByRole("button", { name: /Clear pool/ });
  fireEvent.click(clear);
  const cancel = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" });
  expect(cancel).toHaveFocus();
  fireEvent.keyDown(cancel, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(clear).toHaveFocus();
});

test("an open Clear pool confirmation does not carry over to another instance", async () => {
  const calls = backend([["XYZ-1", 1, 1]]);
  renderView();
  await screen.findByRole("button", { name: "Remove XYZ-1" });
  fireEvent.click(screen.getByRole("button", { name: /Clear pool/ }));
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  act(() => selectionStore.setInstance("i2"));
  await screen.findByRole("button", { name: "Remove XYZ-1" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(calls.some((c) => c.method === "PUT")).toBe(false);
});

/** A result whose graph has the packages of its findings (affected), an idle pool package and edges. */
function graphResult() {
  const findings = [finding("depends_on_pool_entity", "Alpha", "a:b", ["Pool", "p:x"]), finding("shared_package", "Beta", "b:a", null)];
  return result(findings, {
    graph: {
      nodes: [
        { id: "pkg:Alpha", package: "Alpha", role: "new", state: "new", pool_tickets: [], new_entity_count: 1, finding_count: 1 },
        { id: "pkg:Pool", package: "Pool", role: "pool", state: "match", pool_tickets: ["XYZ-1"], new_entity_count: 0, finding_count: 1 },
        { id: "pkg:Beta", package: "Beta", role: "pool", state: "match", pool_tickets: ["XYZ-2"], new_entity_count: 1, finding_count: 1 },
        { id: "pkg:Idle", package: "Idle", role: "pool", state: "dimmed", pool_tickets: ["XYZ-2"], new_entity_count: 0, finding_count: 0 },
      ],
      edges: [{ source: "pkg:Alpha", target: "pkg:Pool", kind: "depends_on_pool_entity", count: 1 }],
    },
  });
}
const graphNode = (pkg: string) => screen.getAllByTestId("release-node").find((n) => n.getAttribute("aria-label")!.startsWith(`Package ${pkg},`))!;

test("Graph tab: shows the graph; selecting a node filters the list, a list package chip marks the node", async () => {
  backend([["XYZ-1", 1, 1], ["XYZ-2", 1, 1]], () => [200, graphResult()]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("NEW-1");
  await screen.findByText(/2 findings:/);
  expect(screen.queryByTestId("release-graph")).toBeNull(); // mounted on the first visit only
  fireEvent.click(screen.getByRole("tab", { name: "Graph" }));
  expect(screen.getByRole("tab", { name: "Graph" })).toHaveAttribute("aria-selected", "true");
  expect(document.getElementById("release-panel-list")).not.toBeVisible();
  await vi.waitFor(() => expect(screen.getAllByTestId("release-node")).toHaveLength(4));
  expect(graphNode("Idle")).toHaveAttribute("aria-disabled", "true");

  fireEvent.click(graphNode("Pool"));
  expect(graphNode("Pool")).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("tab", { name: "List" }));
  expect(screen.getByText("Package: Pool (1)")).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "New ticket uses a pool entity" }).querySelector("li")).toHaveAttribute("data-highlighted", "true");

  // list -> graph: a package chip in a row selects the node
  fireEvent.click(screen.getByRole("button", { name: "Clear package filter" }));
  fireEvent.click(within(screen.getByRole("list", { name: "Same package only" })).getByRole("button", { name: "Beta" }));
  fireEvent.click(screen.getByRole("tab", { name: "Graph" }));
  expect(graphNode("Beta")).toHaveAttribute("aria-pressed", "true");
  expect(graphNode("Pool")).toHaveAttribute("aria-pressed", "false");
  // clicking the selected node again clears the filter in both views
  fireEvent.click(graphNode("Beta"));
  expect(graphNode("Beta")).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(screen.getByRole("tab", { name: "List" }));
  expect(screen.queryByRole("button", { name: "Clear package filter" })).toBeNull();
});

test("List/Graph sub-tabs: arrow keys, Home and End move focus and activate (roving tabindex)", async () => {
  backend([["XYZ-1", 1, 1]], () => [200, graphResult()]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("NEW-1");
  await screen.findByText(/2 findings:/);
  const list = screen.getByRole("tab", { name: "List" });
  const graph = screen.getByRole("tab", { name: "Graph" });
  expect(list).toHaveAttribute("tabindex", "0");
  expect(graph).toHaveAttribute("tabindex", "-1");
  list.focus();
  fireEvent.keyDown(list, { key: "ArrowRight" });
  expect(graph).toHaveFocus();
  expect(graph).toHaveAttribute("aria-selected", "true");
  expect(graph).toHaveAttribute("tabindex", "0");
  fireEvent.keyDown(graph, { key: "ArrowRight" }); // wraps
  expect(list).toHaveFocus();
  fireEvent.keyDown(list, { key: "End" });
  expect(graph).toHaveFocus();
  fireEvent.keyDown(graph, { key: "Home" });
  expect(list).toHaveFocus();
  expect(list).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(list, { key: "ArrowLeft" });
  expect(graph).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(graph, { key: "a" });
  expect(graph).toHaveAttribute("aria-selected", "true");
});

test("no findings: the graph still shows the grayed-out pool; an empty pool graph says so", async () => {
  const idle = { id: "pkg:Idle", package: "Idle", role: "pool" as const, state: "dimmed" as const, pool_tickets: ["XYZ-1"], new_entity_count: 0, finding_count: 0 };
  let graph: ReleaseCheckOut["graph"] = { nodes: [idle], edges: [] };
  backend([["XYZ-1", 1, 1]], () => [200, result([], { graph })]);
  renderView();
  await screen.findByText("XYZ-1");
  submit("NEW-1");
  expect(await screen.findByText("No relation to the release pool")).toBeInTheDocument();
  expect(screen.queryByRole("tablist", { name: "Result view" })).toBeNull();
  const region = screen.getByRole("region", { name: "Pool packages" });
  await vi.waitFor(() => expect(within(region).getByTestId("release-node")).toHaveAttribute("aria-disabled", "true"));

  graph = { nodes: [], edges: [] };
  submit("NEW-2");
  await screen.findByText(/No pool packages to show/);
  expect(screen.queryByTestId("release-node")).toBeNull();
});
