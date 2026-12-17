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
