import { fireEvent, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import { errResponse, instance, renderWithClient, stubFetch } from "../Instances/testUtils";
import SettingsDialog from "./SettingsDialog";

afterEach(() => vi.unstubAllGlobals());

const settings = { scheduled_scan: { enabled: false, interval_minutes: 60, kind: "incremental" }, data_dir: "/data" };

function setup(extra?: (r: { method: string; path: string }) => unknown) {
  return stubFetch((r) => {
    const x = extra?.(r);
    if (x !== undefined) return x;
    if (r.path === "/api/settings") return r.method === "PUT" ? { ...settings, scheduled_scan: (r as unknown as { body: { scheduled_scan: unknown } }).body.scheduled_scan } : settings;
    if (r.path === "/api/instances") return [instance];
    if (r.path === "/api/backups") return [{ file: "b1.db", size: 2048, created_at: "2026-01-01T00:00:00Z" }];
    return {};
  });
}

test("saves scheduled scan settings via PUT", async () => {
  const calls = setup();
  renderWithClient(<SettingsDialog onClose={() => {}} />);
  const enable = await screen.findByLabelText("Run scans on a schedule");
  fireEvent.click(enable);
  fireEvent.change(screen.getByLabelText("Interval (minutes)"), { target: { value: "15" } });
  fireEvent.change(screen.getByLabelText("Scan type"), { target: { value: "full" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await screen.findByText("Saved");
  const put = calls.find((c) => c.method === "PUT")!;
  expect(put.body).toEqual({ scheduled_scan: { enabled: true, interval_minutes: 15, kind: "full" } });
});

test("rejects an invalid interval client-side", async () => {
  const calls = setup();
  renderWithClient(<SettingsDialog onClose={() => {}} />);
  fireEvent.change(await screen.findByLabelText("Interval (minutes)"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  expect(screen.getByText(/whole number of minutes/)).toBeInTheDocument();
  expect(calls.some((c) => c.method === "PUT")).toBe(false);
});

test("restore requires confirmation and explains restart", async () => {
  const calls = setup();
  renderWithClient(<SettingsDialog onClose={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
  expect(calls.some((c) => c.method === "POST")).toBe(false);
  expect(screen.getByRole("alertdialog")).toHaveTextContent(/applied the next time the application starts/);
  fireEvent.click(screen.getByRole("button", { name: "Stage restore" }));
  await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ file: "b1.db" }));
  const done = await screen.findByRole("status");
  expect(done).toHaveTextContent(/stop the app, then start it again/i);
  expect(done).not.toHaveTextContent(/restart/i);
  expect(screen.queryByRole("button", { name: /Shut down/ })).not.toBeInTheDocument();
});

test("a staged restore is shown and can be cancelled", async () => {
  let staged = true;
  const calls = setup((r) => {
    if (r.path !== "/api/backup/restore") return undefined;
    if (r.method === "DELETE") staged = false;
    return { staged };
  });
  renderWithClient(<SettingsDialog onClose={() => {}} />);
  expect(await screen.findByText(/A restore is staged/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel staged restore" }));
  await waitFor(() => expect(screen.queryByText(/A restore is staged/)).not.toBeInTheDocument());
  expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/backup/restore")).toBe(true);
});

test("staging shows the staged notice and cancelling closes the confirmation", async () => {
  let staged = false;
  setup((r) => {
    if (r.path !== "/api/backup/restore") return undefined;
    if (r.method !== "GET") staged = r.method === "POST";
    return { staged };
  });
  renderWithClient(<SettingsDialog onClose={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: /Restore/ }));
  fireEvent.click(screen.getByRole("button", { name: "Stage restore" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cancel staged restore" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
});

test("export links are plain download anchors", async () => {
  setup();
  renderWithClient(<SettingsDialog onClose={() => {}} />);
  const a = await screen.findByRole("link", { name: "Download packages as CSV" });
  await waitFor(() => expect(a).toHaveAttribute("href", "/api/export/packages.csv?instance_id=i1"));
  expect(a).toHaveAttribute("download");
  expect(screen.getAllByRole("link")).toHaveLength(10);
});

test("shows load error", async () => {
  setup((r) => (r.path === "/api/settings" ? errResponse(500, "nope") : undefined));
  renderWithClient(<SettingsDialog onClose={() => {}} />);
  expect(await screen.findByText(/Failed to load settings/)).toBeInTheDocument();
});
