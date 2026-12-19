import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import { buildSearchParams, ticketParam } from "../../api/inventoryApi";
import { selectionStore } from "../../stores/selectionStore";
import PackageBrowser from "../PackageTree";

const page = (items: unknown[]) => ({ items, total: items.length, limit: 50, offset: 0 });
const asset = { id: "a1", name: "createOrder", qualified_name: "x:createOrder", package_name: "P", namespace_path: "x", asset_type: "flow", deprecated: false, extraction_status: "ok" };

test("buildSearchParams omits empty filters", () => {
  const p = buildSearchParams({ q: " foo ", instance_id: "i", filters: { package: "", type: "flow", deprecated: "true", extraction_status: "" } });
  expect(p.toString()).toBe("q=foo&instance_id=i&type=flow&deprecated=true&limit=50&offset=0");
});

test("buildSearchParams sends a trimmed ticket and never a blank one", () => {
  const filters = { package: "", type: "", deprecated: "any" as const, extraction_status: "" as const };
  expect(buildSearchParams({ q: "x", filters, ticket: " XYZ-1234 " }).get("ticket")).toBe("XYZ-1234");
  expect(buildSearchParams({ q: "x", filters, ticket: "  " }).has("ticket")).toBe(false);
  expect(ticketParam("  ")).toBe("");
  expect(ticketParam(" xyz-1 ")).toBe("&ticket=xyz-1");
});

test("an active Ticket filter is sent with the package list, the tree and the search", async () => {
  selectionStore.reset();
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    const body = url === "/api/instances" ? [{ id: "i1", name: "IS1" }]
      : url.includes("/packages?") ? page([{ id: "p", name: "P", asset_count: 0, coverage: { ratio: 1, assets_with_dependency_errors: 0, assets_total: 0 }, enabled: true }])
      : url.includes("/tree?") ? { nodes: [{ kind: "asset", key: "a1", label: "createOrder", asset_type: "flow", asset_id: "a1" }] }
      : url.includes("asset-types") ? []
      : url.startsWith("/api/search") ? page([asset]) : page([]);
    return new Response(JSON.stringify(body));
  }));
  render(<QueryClientProvider client={new QueryClient()}><PackageBrowser /></QueryClientProvider>);
  await screen.findByRole("treeitem", { name: /^P/ });
  fireEvent.change(screen.getByLabelText("Ticket"), { target: { value: " xyz-1234 " } });
  await waitFor(() => expect(calls.some((c) => c.includes("/packages?") && c.includes("ticket=xyz-1234"))).toBe(true));
  fireEvent.click(await screen.findByRole("treeitem", { name: /^P/ }));
  await screen.findByText("createOrder");
  expect(calls.find((c) => c.includes("/tree?"))).toContain("&ticket=xyz-1234");
  fireEvent.change(screen.getByLabelText("Search assets"), { target: { value: "create" } });
  await waitFor(() => expect(calls.some((c) => c.startsWith("/api/search"))).toBe(true));
  expect(calls.find((c) => c.startsWith("/api/search"))).toContain("ticket=xyz-1234");
  expect(await screen.findByText(/1 result with XYZ-1234/)).toBeInTheDocument();
  vi.unstubAllGlobals();
});

test("search is debounced and sends filter params", async () => {
  selectionStore.reset();
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    const body = url.startsWith("/api/instances?") || url === "/api/instances" ? [{ id: "i1", name: "IS1" }]
      : url.includes("/packages?") ? page([{ id: "p", name: "P", asset_count: 0, coverage: { ratio: 1, assets_with_dependency_errors: 0, assets_total: 0 }, enabled: true }])
      : url.includes("asset-types") ? [{ asset_type: "flow", count: 1 }]
      : url.startsWith("/api/search") ? page([asset]) : page([]);
    return new Response(JSON.stringify(body));
  }));
  render(<QueryClientProvider client={new QueryClient()}><PackageBrowser /></QueryClientProvider>);
  const box = await screen.findByLabelText("Search assets");
  await screen.findByRole("option", { name: "flow (1)" });
  fireEvent.change(screen.getByLabelText("Filter by asset type"), { target: { value: "flow" } });
  fireEvent.change(box, { target: { value: "cre" } });
  fireEvent.change(box, { target: { value: "create" } });
  expect(calls.filter((c) => c.startsWith("/api/search"))).toHaveLength(0);
  await screen.findByText("createOrder");
  const searches = calls.filter((c) => c.startsWith("/api/search"));
  expect(searches).toHaveLength(1);
  expect(searches[0]).toContain("q=create");
  expect(searches[0]).toContain("instance_id=i1");
  expect(searches[0]).toContain("type=flow");
  // result actions
  fireEvent.click(screen.getByLabelText("Add createOrder to graph"));
  expect(selectionStore.getState().addRequest?.assetIds).toEqual(["a1"]);
  fireEvent.click(screen.getByLabelText("Reveal createOrder in tree"));
  expect(selectionStore.getState().revealRequest?.packageName).toBe("P");
  vi.unstubAllGlobals();
});
