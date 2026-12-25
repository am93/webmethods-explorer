import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import PackageBrowser from "../PackageTree";
import ManagementDialogs from "../Settings/ManagementDialogs";
import { selectionStore } from "../../stores/selectionStore";
import { dialogStore } from "./dialogStore";
import { instance, stubFetch } from "./testUtils";

beforeEach(() => selectionStore.reset());
afterEach(() => { dialogStore.close(); vi.unstubAllGlobals(); });

function renderBoth() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PackageBrowser />
      <ManagementDialogs />
    </QueryClientProvider>,
  );
}

test("empty state offers an Add instance call to action that opens the form", async () => {
  stubFetch((r) => (r.path === "/api/instances" ? [] : {}));
  renderBoth();
  fireEvent.click(await screen.findByRole("button", { name: /Add instance/ }));
  expect(await screen.findByRole("form", { name: "Add instance" })).toBeInTheDocument();
});

test("instance picker has an Add instance entry", async () => {
  stubFetch((r) => (r.path === "/api/instances" ? [instance] : r.path.endsWith("asset-types") ? [] : { items: [], total: 0, limit: 1, offset: 0 }));
  renderBoth();
  const select = await screen.findByLabelText("Packages folder instance");
  fireEvent.change(select, { target: { value: "__add_instance__" } });
  expect(await screen.findByRole("form", { name: "Add instance" })).toBeInTheDocument();
});

test("delete asks for confirmation before calling the API", async () => {
  const calls = stubFetch((r) => (r.path === "/api/instances" ? [instance] : r.path.endsWith("asset-types") ? [] : { items: [], total: 0, limit: 1, offset: 0 }));
  renderBoth();
  dialogStore.open("instances");
  fireEvent.click(await screen.findByRole("button", { name: "Delete DEV" }));
  expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  expect(screen.getByRole("alertdialog")).toHaveTextContent(/release ticket pool.*rescan cannot/i);
  fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
  await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/instances/i1")).toBe(true));
});
