import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, vi } from "vitest";
import App from "../../App";
import { shutdownStore } from "./shutdownStore";

afterEach(() => {
  shutdownStore.reset();
  vi.unstubAllGlobals();
});

type Post = () => Response | Promise<Response>;

function setup(canShutdown: boolean, post: Post = () => new Response(JSON.stringify({ status: "stopping" }), { status: 202 })) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === "/api/application/shutdown") return post();
    if (url === "/api/application") return new Response(JSON.stringify({ app: "webmethods-explorer", instance_id: "x", can_shutdown: canShutdown }));
    if (url === "/api/instances") return new Response("[]");
    return new Response(JSON.stringify({ items: [], total: 0, limit: 1, offset: 0 }));
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><App /></QueryClientProvider>);
  return { calls, client };
}

const openDialog = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Shut down" }));
  return screen.getByRole("dialog", { name: "Shut down the app" });
};
const posts = (calls: { url: string }[]) => calls.filter((c) => c.url === "/api/application/shutdown").length;

test("no control when the server cannot be shut down from here", async () => {
  const { calls } = setup(false);
  await waitFor(() => expect(calls.some((c) => c.url === "/api/application")).toBe(true));
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole("button", { name: "Shut down" })).not.toBeInTheDocument();
});

test("asks first; Cancel does nothing", async () => {
  const { calls } = setup(true);
  const dialog = await openDialog();
  expect(dialog).toHaveTextContent(/running scan will be cancelled/i);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(posts(calls)).toBe(0);
});

test("confirm shuts down, shows the stopped page and stops talking to the server", async () => {
  const { calls, client } = setup(true);
  const dialog = await openDialog();
  fireEvent.click(within(dialog).getByRole("button", { name: "Shut down" }));
  expect(await screen.findByRole("heading", { name: "The app has stopped. You can close this tab." })).toBeInTheDocument();
  const sent = calls.find((c) => c.url === "/api/application/shutdown")!;
  expect(sent.init).toMatchObject({ method: "POST", headers: { "X-Requested-With": "wm-explorer" } });
  expect(screen.queryByText("Packages")).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(client.getQueryCache().getAll()).toHaveLength(0);
});

test("a failure is shown and the app stays usable", async () => {
  const { calls } = setup(true, () => new Response(JSON.stringify({ detail: "only from this computer" }), { status: 403 }));
  const dialog = await openDialog();
  fireEvent.click(within(dialog).getByRole("button", { name: "Shut down" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("only from this computer");
  expect(screen.getByText("Packages")).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(posts(calls)).toBe(1);
});

test("after staging a restore, Shut down is offered and opens the same confirmation", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/application") return new Response(JSON.stringify({ can_shutdown: true }));
    if (url === "/api/instances") return new Response("[]");
    if (url === "/api/backups") return new Response(JSON.stringify([{ file: "b1.db", size: 1, created_at: "2026-01-01T00:00:00Z" }]));
    if (url === "/api/settings") return new Response(JSON.stringify({ scheduled_scan: { enabled: false, interval_minutes: 60, kind: "full" }, data_dir: "/d" }));
    return new Response(JSON.stringify({ items: [], total: 0, limit: 1, offset: 0 }));
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><App /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
  fireEvent.click(screen.getByRole("button", { name: "Stage restore" }));
  const done = await screen.findByText(/Restore staged/);
  expect(done).toHaveTextContent(/use Shut down .*then start the app again/);
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Shut down…" }));
  expect(screen.getByRole("dialog", { name: "Shut down the app" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
});
