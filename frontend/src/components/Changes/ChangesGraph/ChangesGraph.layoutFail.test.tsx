import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import { MOCK_SHAS, mockGitApi } from "../mockGit";
import ChangesGraph from "./index";

// ELK fails: the graph must fall back to a simple layout instead of an empty canvas (and no unhandled rejection).
vi.mock("./layout", async (orig) => ({
  ...(await orig<typeof import("./layout")>()),
  layoutChanges: vi.fn(() => Promise.reject(new Error("elk failed"))),
}));

afterEach(() => window.history.replaceState(null, "", "/"));

test("a failed graph layout shows every package in a simple layout and says so", async () => {
  window.history.replaceState(null, "", "/?mockGit=1");
  const status = await mockGitApi.status("i");
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <div style={{ width: 900, height: 600 }}>
        <ChangesGraph instanceId="i" selection={{ kind: "range", anchor: MOCK_SHAS.c5, head: MOCK_SHAS.c1 }} status={status} />
      </div>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Graph layout failed - showing a simple layout")).toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByTestId("change-package")).toHaveLength(3));
});
