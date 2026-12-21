import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import App from "../../App";
import { selectionStore } from "../../stores/selectionStore";
import { viewStore } from "./viewStore";
import { resetMockRelease } from "./mockRelease";

function renderApp() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App />
    </QueryClientProvider>,
  );
}

const urls: string[] = [];
beforeEach(() => {
  urls.length = 0;
  selectionStore.reset();
  viewStore.reset();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    if (url.includes("/ticket-pool")) return new Response(JSON.stringify({ tickets: [], total: 0, max_tickets: 200 }));
    return new Response(JSON.stringify({ items: [], total: 0, limit: 1, offset: 0 }));
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const tab = (name: string) => screen.getByRole("tab", { name });

test("the header view toggle is a keyboard-accessible tablist controlling three panels", () => {
  renderApp();
  const explorer = tab("Explorer");
  const release = tab("Release check");
  expect(explorer).toHaveAttribute("aria-selected", "true");
  expect(explorer).toHaveAttribute("tabindex", "0");
  expect(release).toHaveAttribute("tabindex", "-1");
  expect(document.getElementById(explorer.getAttribute("aria-controls")!)).toHaveAttribute("role", "tabpanel");
  // the release view is not mounted (no pool request) until it is first shown
  expect(urls.some((u) => u.includes("ticket-pool"))).toBe(false);

  act(() => explorer.focus());
  fireEvent.keyDown(explorer, { key: "ArrowRight" });
  expect(release).toHaveAttribute("aria-selected", "true");
  expect(release).toHaveFocus();
  const releasePanel = document.getElementById(release.getAttribute("aria-controls")!)!;
  expect(releasePanel).not.toHaveAttribute("hidden");
  expect(document.getElementById(explorer.getAttribute("aria-controls")!)).toHaveAttribute("hidden");
  fireEvent.keyDown(release, { key: "ArrowLeft" });
  expect(explorer).toHaveAttribute("aria-selected", "true");
  expect(explorer).toHaveFocus();
  expect(releasePanel).toHaveAttribute("hidden");
  fireEvent.keyDown(explorer, { key: "End" });
  const changes = tab("Changes");
  expect(changes).toHaveAttribute("aria-selected", "true");
  expect(changes).toHaveFocus();
  expect(document.getElementById(changes.getAttribute("aria-controls")!)).not.toHaveAttribute("hidden");
  expect(releasePanel).toHaveAttribute("hidden");
  expect(document.getElementById(explorer.getAttribute("aria-controls")!)).toHaveAttribute("hidden");
  fireEvent.keyDown(changes, { key: "ArrowLeft" });
  expect(release).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(release, { key: "Home" });
  expect(explorer).toHaveAttribute("aria-selected", "true");
});

test("the Changes view is not mounted (no git request) until it is first shown", () => {
  renderApp();
  fireEvent.click(tab("Release check"));
  expect(urls.some((u) => u.includes("/git/"))).toBe(false);
});

test("switching to the release check and back keeps the explorer's graph seeds and view", () => {
  renderApp();
  const byPackage = () => screen.getByRole("tab", { name: /By package/ });
  act(() => selectionStore.requestAddToGraph(["pkg:Acme"]));
  act(() => selectionStore.requestAddToGraph(["asset-1"])); // switches to the asset view
  fireEvent.click(byPackage()); // back to the package view by hand: only kept state remembers this
  expect(byPackage()).toHaveAttribute("aria-selected", "true");
  fireEvent.click(tab("Release check"));
  expect(screen.queryByRole("tab", { name: /By package/ })).toBeNull(); // hidden, still mounted
  fireEvent.click(tab("Explorer"));
  // A remounted explorer would replay only the last add request (the asset view, no package seed).
  expect(byPackage()).toHaveAttribute("aria-selected", "true");
  expect(byPackage()).toHaveTextContent("1");
  expect(screen.getByRole("tab", { name: /By asset/ })).toHaveTextContent("1");
});

test("?mockRelease=1 works without a backend: pool, check, list", async () => {
  resetMockRelease();
  window.history.replaceState(null, "", "/?mockRelease=1");
  renderApp();
  fireEvent.click(tab("Release check"));
  expect(await screen.findByRole("button", { name: "Remove XYZ-2000" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("New ticket"), { target: { value: "xyz-1234" } });
  fireEvent.click(screen.getByRole("button", { name: "Check" }));
  expect(await screen.findByText(/findings:/)).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Same entity changed in both" })).toBeInTheDocument();
  expect(urls.some((u) => u.includes("ticket-pool") || u.includes("release-check"))).toBe(false);
  resetMockRelease();
});
