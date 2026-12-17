import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import App from "./App";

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
