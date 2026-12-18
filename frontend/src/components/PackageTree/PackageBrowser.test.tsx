import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { selectionStore } from "../../stores/selectionStore";
import PackageBrowser from "./index";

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
