import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { selectionStore } from "../../stores/selectionStore";
import PackageBrowser from "./index";
import { mockInventoryApi } from "./mockInventory";

function renderBrowser() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PackageBrowser />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  window.history.replaceState(null, "", "/?mockInventory=1");
  selectionStore.reset();
});
afterEach(() => window.history.replaceState(null, "", "/"));

const item = (name: string) => screen.getByRole("treeitem", { name: new RegExp(`^${name}`) });

test("lazy-loads levels, expands and collapses", async () => {
  renderBrowser();
  await screen.findByRole("treeitem", { name: /OrderPkg/ });
  expect(screen.queryByText("createOrder")).toBeNull();
  fireEvent.click(item("OrderPkg"));
  await screen.findByText("orders");
  expect(item("OrderPkg")).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(item("OrderPkg"));
  expect(screen.queryByText("orders")).toBeNull();
});

test("keyboard navigation expands and moves, multi-select and details", async () => {
  renderBrowser();
  const tree = await screen.findByRole("tree");
  await screen.findByRole("treeitem", { name: /OrderPkg/ });
  fireEvent.focus(tree);
  fireEvent.keyDown(tree, { key: "End" }); // packages are sorted by name: OrderPkg is last
  fireEvent.keyDown(tree, { key: "ArrowRight" }); // expand OrderPkg
  await screen.findByText("rootService");
  fireEvent.keyDown(tree, { key: "ArrowDown" }); // orders folder
  fireEvent.keyDown(tree, { key: "ArrowDown" }); // rootService (asset)
  fireEvent.keyDown(tree, { key: "Enter" });
  expect(selectionStore.getState().selectedAssetIds).toEqual(["OrderPkg/rootService"]);
  expect(selectionStore.getState().activeAssetId).toBe("OrderPkg/rootService");
  expect(screen.getByRole("treeitem", { name: /rootService/ })).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(tree, { key: "ArrowLeft" }); // asset -> parent
  expect(tree).toHaveAttribute("aria-activedescendant", expect.stringContaining("p:OrderPkg"));
});

test("ctrl-click multi-selects assets and context menu adds to graph", async () => {
  renderBrowser();
  fireEvent.click(await screen.findByRole("treeitem", { name: /CommonPkg/ }));
  fireEvent.click(await screen.findByText("common"));
  fireEvent.click(await screen.findByText("docs"));
  fireEvent.click(await screen.findByText("util"));
  fireEvent.click(await screen.findByText("Envelope"));
  fireEvent.click(await screen.findByText("logEvent"), { ctrlKey: true });
  expect(selectionStore.getState().selectedAssetIds).toHaveLength(2);
  fireEvent.contextMenu(screen.getByText("logEvent"));
  const menu = screen.getByRole("menu");
  fireEvent.click(within(menu).getByRole("menuitem", { name: /Add 2 to graph/ }));
  expect(selectionStore.getState().addRequest?.assetIds).toHaveLength(2);
});

test("group by type inserts group rows", async () => {
  renderBrowser();
  fireEvent.click(await screen.findByRole("treeitem", { name: /OrderPkg/ }));
  await screen.findByText("rootService");
  fireEvent.click(screen.getByRole("button", { name: /Group by type/ }));
  expect(await screen.findByRole("treeitem", { name: /^flow/ })).toBeInTheDocument();
  expect(screen.queryByText("rootService")).toBeNull();
});

test("package scan indicator is exposed", async () => {
  renderBrowser();
  await screen.findByRole("treeitem", { name: /OrderPkg/ });
  await waitFor(() => expect(screen.getByRole("img", { name: "Never scanned" })).toBeInTheDocument());
});

test("clicking a package shows its details in the right pane (store) and expands it", async () => {
  renderBrowser();
  fireEvent.click(await screen.findByRole("treeitem", { name: /CommonPkg/ }));
  expect(selectionStore.getState().activePackage).toBe("CommonPkg");
  expect(selectionStore.getState().activeAssetId).toBeNull();
  await screen.findByText("common");
  // selecting an asset afterwards replaces the package view
  selectionStore.focusAsset("OrderPkg/rootService");
  expect(selectionStore.getState().activePackage).toBeNull();
});

test("scrolling is not forced back to the clicked row", async () => {
  renderBrowser();
  const tree = await screen.findByRole("tree");
  fireEvent.click(await screen.findByRole("treeitem", { name: /OrderPkg/ })); // focuses + expands
  await screen.findByText("orders");
  tree.scrollTop = 120; // user scrolls away from the focused row
  fireEvent.scroll(tree);
  fireEvent.scroll(tree);
  expect(tree.scrollTop).toBe(120); // used to snap back to the focused row on every render
});

test("keyboard Enter on a package row shows its details and expands it", async () => {
  renderBrowser();
  const tree = await screen.findByRole("tree");
  await screen.findByRole("treeitem", { name: /OrderPkg/ });
  fireEvent.focus(tree);
  fireEvent.keyDown(tree, { key: "Enter" }); // first row by name: CommonPkg
  expect(selectionStore.getState().activePackage).toBe("CommonPkg");
  await screen.findByText("common");
});

test("package list can be filtered by name and status, and sorted", async () => {
  renderBrowser();
  await screen.findByRole("treeitem", { name: /OrderPkg/ });
  const order = () => screen.getAllByRole("treeitem").map((e) => e.textContent ?? "").map((t) => /^(\w+Pkg)/.exec(t)?.[1]);
  expect(order()).toEqual(["CommonPkg", "DbAdapterPkg", "NeverScannedPkg", "OrderPkg"]); // name, ascending
  fireEvent.change(screen.getByLabelText("Sort packages by"), { target: { value: "assets" } });
  fireEvent.click(screen.getByRole("button", { name: /Ascending/ })); // -> descending
  expect(order()[0]).toBe("OrderPkg"); // most assets first
  fireEvent.change(screen.getByLabelText("Filter packages"), { target: { value: "adapter" } });
  expect(order()).toEqual(["DbAdapterPkg"]);
  expect(screen.getByText("1 of 4 packages")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Filter packages"), { target: { value: "zzz" } });
  expect(screen.getByText(/No packages match the filter/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  fireEvent.change(screen.getByLabelText("Filter packages by status"), { target: { value: "disabled" } });
  expect(order()).toEqual(["NeverScannedPkg"]);
});

test("the Ticket filter shows only packages and entities with that ticket and can add them to the graph", async () => {
  renderBrowser();
  await screen.findByRole("treeitem", { name: /OrderPkg/ });
  const field = screen.getByLabelText("Ticket");
  expect(field).toHaveAttribute("placeholder", "XYZ-1234");
  expect(screen.queryByRole("button", { name: "Add all packages with this ticket to graph" })).toBeNull();
  fireEvent.change(field, { target: { value: " xyz-1234 " } });
  // debounced like the search box, then only the packages with the ticket are listed
  expect(await screen.findByText("2 packages with XYZ-1234")).toBeInTheDocument();
  expect(screen.getAllByRole("treeitem").map((e) => /^(\w+Pkg)/.exec(e.textContent ?? "")?.[1])).toEqual(["CommonPkg", "OrderPkg"]);
  // expanding shows only the entities with the ticket (and the folders leading to them)
  fireEvent.click(item("OrderPkg"));
  fireEvent.click(await screen.findByText("orders"));
  fireEvent.click(await screen.findByText("api"));
  expect(await screen.findByText("createOrder")).toBeInTheDocument();
  expect(screen.getByText("cancelOrder")).toBeInTheDocument();
  expect(screen.queryByText("legacySubmit")).toBeNull();
  expect(screen.queryByText("docs")).toBeNull();
  expect(screen.queryByText("rootService")).toBeNull();
  // the button puts the ticket seed on the graph
  fireEvent.click(screen.getByRole("button", { name: "Add all packages with this ticket to graph" }));
  expect(selectionStore.getState().addRequest?.assetIds).toEqual(["ticket:XYZ-1234"]);
  expect(screen.getByRole("status")).toHaveTextContent(/Ticket XYZ-1234: its packages added to the graph/);
  // an unknown ticket lists nothing (and no button); clearing restores the normal list
  fireEvent.change(field, { target: { value: "XYZ-9" } });
  expect(await screen.findByText(/No packages with ticket/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add all packages with this ticket to graph" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear ticket filter" }));
  expect(await screen.findByText("4 packages")).toBeInTheDocument();
});

test("a whitespace-only ticket is no filter", async () => {
  renderBrowser();
  await screen.findByRole("treeitem", { name: /OrderPkg/ });
  fireEvent.change(screen.getByLabelText("Ticket"), { target: { value: "   " } });
  await new Promise((r) => setTimeout(r, 350));
  expect(screen.getByText("4 packages")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add all packages with this ticket to graph" })).toBeNull();
});

test("the ticket is trimmed and upper-cased before it is sent, so it shares the graph pane's cache entry", async () => {
  const spy = vi.spyOn(mockInventoryApi, "listPackages");
  renderBrowser();
  await screen.findByRole("treeitem", { name: /OrderPkg/ });
  fireEvent.change(screen.getByLabelText("Ticket"), { target: { value: " xyz-1234 " } });
  await screen.findByText("2 packages with XYZ-1234");
  expect(spy.mock.calls.some((c) => c[1] === "XYZ-1234")).toBe(true);
  expect(spy.mock.calls.some((c) => c[1] === "xyz-1234")).toBe(false);
  spy.mockRestore();
});

test("mock inventory: package tickets are distinct, counted per entity and naturally sorted", async () => {
  expect(await mockInventoryApi.packageTickets("inst-1", "OrderPkg")).toEqual({
    package: "OrderPkg", tickets: [{ ticket: "XYZ-1234", asset_count: 2 }, { ticket: "XYZ-2000", asset_count: 1 }],
  });
  expect((await mockInventoryApi.packageTickets("inst-1", "NoSuchPkg")).tickets).toEqual([]);
});

test("the entities button appears with the Ticket filter and adds the ticket's entities to the graph", async () => {
  renderBrowser();
  await screen.findByRole("treeitem", { name: /OrderPkg/ });
  const label = "Add all entities with this ticket to graph";
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  fireEvent.change(screen.getByLabelText("Ticket"), { target: { value: "xyz-1234" } });
  fireEvent.click(await screen.findByRole("button", { name: label }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Ticket XYZ-1234: \d+ entities added to the graph\./));
  expect(selectionStore.getState().addRequest?.assetIds.length).toBeGreaterThan(0);
  expect(selectionStore.getState().addRequest?.assetIds.some((i) => i.startsWith("ticket:"))).toBe(false);
});
