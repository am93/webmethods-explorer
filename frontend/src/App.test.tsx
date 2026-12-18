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
