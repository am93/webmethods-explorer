import { act, render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import App from "./App";
import { selectionStore } from "./stores/selectionStore";

test("renders three panes and About shows version", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ version: "9.9.9", build_date: "d", git_commit: "abc" }))));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <App />
    </QueryClientProvider>,
  );
  expect(screen.getByText("Packages")).toBeInTheDocument();
  expect(screen.getByText("Dependency graph")).toBeInTheDocument();
  expect(screen.getByText("Details")).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("About"));
  expect(await screen.findByText("9.9.9")).toBeInTheDocument();
});

test("adding a package selects the package view and counts it; adding assets switches to the asset view", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [], total: 0, limit: 1, offset: 0 }))));
  render(<QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>);
  const tabs = () => ({ pkg: screen.getByRole("tab", { name: /By package/ }), asset: screen.getByRole("tab", { name: /By asset/ }) });
  expect(screen.getByText(/Add package to graph/)).toBeInTheDocument(); // empty-state hint
  act(() => selectionStore.requestAddToGraph(["pkg:Acme"]));
  expect(tabs().pkg).toHaveAttribute("aria-selected", "true");
  expect(tabs().pkg).toHaveTextContent("1");
  act(() => selectionStore.requestAddToGraph(["asset-1"]));
  expect(tabs().asset).toHaveAttribute("aria-selected", "true");
  fireEvent.click(tabs().pkg);
  expect(tabs().pkg).toHaveAttribute("aria-selected", "true");
});

test("Clear graph removes all seeds from both views and returns to the empty state", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [], total: 0, limit: 1, offset: 0 }))));
  render(<QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>);
  const clear = () => screen.getByRole("button", { name: /Clear graph/ });
  expect(clear()).toBeDisabled();
  act(() => selectionStore.requestAddToGraph(["pkg:Acme", "pkg:Beta"]));
  act(() => selectionStore.requestAddToGraph(["asset-1"]));
  expect(clear()).toBeEnabled();
  fireEvent.click(clear());
  expect(clear()).toBeDisabled();
  expect(screen.getByRole("tab", { name: /By package/ })).toHaveTextContent("0");
  expect(screen.getByRole("tab", { name: /By asset/ })).toHaveTextContent("0");
  // adding after a clear starts fresh
  act(() => selectionStore.requestAddToGraph(["pkg:Gamma"]));
  expect(screen.getByRole("tab", { name: /By package/ })).toHaveTextContent("1");
});

test("a ticket seed goes to the package view as 'Ticket <T>' and reaches the graph request as ticket:<T>", async () => {
  selectionStore.reset();
  const graphBodies: { seeds: string[]; level: string }[] = [];
  const urls: string[] = [];
  const pkgPage = { items: [{ id: "p", name: "Acme", asset_count: 1, coverage: { ratio: 1, assets_with_dependency_errors: 0, assets_total: 1 }, enabled: true, last_scanned_at: null }], total: 1, limit: 500, offset: 0 };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    urls.push(url);
    if (url.includes("/dependencies/graph")) {
      graphBodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ nodes: [], edges: [], truncated: false, stats: { nodes: 0, edges: 0, unresolved: 0 } }));
    }
    if (url === "/api/instances") return new Response(JSON.stringify([{ id: "i1", name: "IS1" }]));
    if (url.includes("/packages?")) return new Response(JSON.stringify(pkgPage));
    if (url.includes("asset-types")) return new Response("[]");
    return new Response(JSON.stringify({ items: [], total: 0, limit: 1, offset: 0 }));
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><App /></QueryClientProvider>);
  await screen.findByRole("treeitem", { name: /Acme/ });
  act(() => selectionStore.requestAddToGraph(["ticket:XYZ-1234"]));
  const pkgTab = screen.getByRole("tab", { name: /By package/ });
  expect(pkgTab).toHaveAttribute("aria-selected", "true");
  expect(pkgTab).toHaveTextContent("1");
  expect(screen.getByText("Ticket XYZ-1234")).toBeInTheDocument();
  await vi.waitFor(() => expect(graphBodies.length).toBeGreaterThan(0));
  expect(graphBodies.at(-1)).toMatchObject({ level: "package", seeds: ["ticket:XYZ-1234"] });
  // the ticket is not taken for an asset id, and its packages are looked up (they are reference packages)
  expect(urls.some((u) => u.includes("/api/assets/"))).toBe(false);
  await vi.waitFor(() => expect(urls.some((u) => u.includes("/packages?") && u.includes("ticket=XYZ-1234"))).toBe(true));
  vi.unstubAllGlobals();
});

test("adding an asset of a ticket package keeps the ticket restriction; other packages and explicit adds still count", async () => {
  selectionStore.reset();
  const graphBodies: { seeds: string[]; level: string }[] = [];
  const pkg = (name: string) => ({ id: name, name, asset_count: 1, coverage: { ratio: 1, assets_with_dependency_errors: 0, assets_total: 1 }, enabled: true, last_scanned_at: null });
  const page = (items: unknown[]) => ({ items, total: items.length, limit: 500, offset: 0 });
  const asset = (id: string, packageName: string) => ({ id, name: id, package_name: packageName, qualified_name: `x:${id}`, asset_type: "flow", tickets: [] });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/dependencies/graph")) {
      graphBodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ nodes: [], edges: [], truncated: false, stats: { nodes: 0, edges: 0, unresolved: 0 } }));
    }
    if (url === "/api/instances") return new Response(JSON.stringify([{ id: "i1", name: "IS1" }]));
    if (url.includes("/packages?") && url.includes("ticket=XYZ-1234")) return new Response(JSON.stringify(page([pkg("Acme")])));
    if (url.includes("/packages?")) return new Response(JSON.stringify(page([pkg("Acme"), pkg("Beta")])));
    if (url.includes("/api/assets/a-acme")) return new Response(JSON.stringify(asset("a-acme", "Acme")));
    if (url.includes("/api/assets/a-beta")) return new Response(JSON.stringify(asset("a-beta", "Beta")));
    if (url.includes("asset-types")) return new Response("[]");
    return new Response(JSON.stringify({ items: [], total: 0, limit: 1, offset: 0 }));
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><App /></QueryClientProvider>);
  await screen.findByRole("treeitem", { name: /Beta/ });
  const pkgTab = () => screen.getByRole("tab", { name: /By package/ });
  const lastSeeds = () => graphBodies.filter((b) => b.level === "package").at(-1)?.seeds;
  act(() => selectionStore.requestAddToGraph(["ticket:XYZ-1234"]));
  await vi.waitFor(() => expect(lastSeeds()).toEqual(["ticket:XYZ-1234"]));

  act(() => selectionStore.requestAddToGraph(["a-acme"])); // its package Acme is already there through the ticket
  await new Promise((r) => setTimeout(r, 50));
  fireEvent.click(pkgTab());
  expect(pkgTab()).toHaveTextContent("1");
  await vi.waitFor(() => expect(lastSeeds()).toEqual(["ticket:XYZ-1234"]));

  act(() => selectionStore.requestAddToGraph(["a-beta"])); // Beta has no ticket: added as a plain package
  fireEvent.click(pkgTab());
  await vi.waitFor(() => expect(pkgTab()).toHaveTextContent("2"));
  await vi.waitFor(() => expect(lastSeeds()).toEqual(["Beta", "ticket:XYZ-1234"]));

  act(() => selectionStore.requestAddToGraph(["pkg:Acme"])); // an explicit add still wins
  await vi.waitFor(() => expect(lastSeeds()).toEqual(["Beta", "Acme", "ticket:XYZ-1234"]));
  vi.unstubAllGlobals();
});
