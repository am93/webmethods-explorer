import { fireEvent, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import type { ScanOut } from "../../api/managementTypes";
import { POLL_MS, scanPollInterval } from "../../hooks/useScans";
import { selectionStore } from "../../stores/selectionStore";
import { errResponse, instance, renderWithClient, stubFetch } from "../Instances/testUtils";
import ScansPanel from "./ScansPanel";

const base: ScanOut = {
  id: "s1", instance_id: "i1", kind: "full", status: "running", complete: false, target_package: null, started_at: "2026-01-01T00:00:00Z",
  ended_at: null, duration_s: null, packages_scanned: 1, assets_discovered: 5, assets_updated: 0, assets_unchanged: 0, assets_removed: 0,
  dependencies_discovered: 0, unresolved_references: 0, extraction_errors: 0, api_errors: 0,
  progress: { phase: "extracting", packages_total: 4, packages_done: 1, current_package: "Pkg" },
};

beforeEach(() => selectionStore.reset());
afterEach(() => vi.unstubAllGlobals());

test("poll interval only while queued/running", () => {
  expect(scanPollInterval({ ...base, status: "running" })).toBe(POLL_MS);
  expect(scanPollInterval({ ...base, status: "queued" })).toBe(POLL_MS);
  for (const status of ["succeeded", "partial", "failed", "cancelled", "interrupted"] as const)
    expect(scanPollInterval({ ...base, status })).toBe(false);
  expect(scanPollInterval(undefined)).toBe(false);
});

test("starting a scan polls GET /scans/{id} until it finishes, then stops and refreshes inventory", async () => {
  let started = false;
  let polls = 0;
  const calls = stubFetch((r) => {
    if (r.path === "/api/instances") return [instance];
    if (r.method === "POST" && r.path === "/api/scans") { started = true; return { ...base }; }
    if (r.path.startsWith("/api/scans?")) return { items: started ? [{ ...base, status: polls > 0 ? "partial" : "running" }] : [], total: 0, limit: 25, offset: 0 };
    if (r.path === "/api/scans/s1") {
      polls++;
      return polls < 2 ? { ...base } : { ...base, status: "partial", complete: false, progress: null, extraction_errors: 1 };
    }
    if (r.path.startsWith("/api/scans/s1/errors")) return { items: [], total: 0, limit: 20, offset: 0 };
    return {};
  });
  const { client } = renderWithClient(<ScansPanel initialInstanceId="i1" onClose={() => {}} />);
  const invalidate = vi.spyOn(client, "invalidateQueries");
  await screen.findByRole("option", { name: "DEV" });
  fireEvent.click(screen.getByRole("button", { name: /Start scan/ }));
  expect(await screen.findByRole("progressbar")).toBeInTheDocument();
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({ instance_id: "i1", kind: "incremental" });

  await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull(), { timeout: 5000 });
  expect(screen.getAllByText("Partial").length).toBeGreaterThan(0);
  expect(screen.getByText(/never removes assets/, { selector: "p.text-amber-300" })).toBeInTheDocument();
  expect(await screen.findByText(/kept only for the 20 most recent scans/)).toBeInTheDocument(); // counters > 0, rows pruned
  expect(invalidate.mock.calls.some(([f]) => (f as { queryKey?: unknown[] }).queryKey?.[0] === "inv")).toBe(true);

  const settled = calls.filter((c) => c.path === "/api/scans/s1").length;
  await new Promise((r) => setTimeout(r, POLL_MS * 1.5));
  expect(calls.filter((c) => c.path === "/api/scans/s1").length).toBe(settled);
}, 15000);

test("409 shows an explanation and attaches to the running scan", async () => {
  stubFetch((r) => {
    if (r.path === "/api/instances") return [instance];
    if (r.method === "POST") return errResponse(409, "already running");
    if (r.path.startsWith("/api/scans?")) return { items: [], total: 0, limit: 25, offset: 0 };
    return {};
  });
  renderWithClient(<ScansPanel initialInstanceId="i1" onClose={() => {}} />);
  await screen.findByRole("option", { name: "DEV" });
  fireEvent.click(screen.getByRole("button", { name: /Start scan/ }));
  expect(await screen.findByText(/already queued or running/)).toBeInTheDocument();
});

test("package scan sends the chosen package", async () => {
  const calls = stubFetch((r) => {
    if (r.path === "/api/instances") return [instance];
    if (r.path.includes("/packages")) return { items: [{ name: "PkgA" }, { name: "PkgB" }], total: 2, limit: 500, offset: 0 };
    if (r.method === "POST") return { ...base, kind: "package", target_package: "PkgB" };
    if (r.path.startsWith("/api/scans?")) return { items: [], total: 0, limit: 25, offset: 0 };
    return { ...base };
  });
  renderWithClient(<ScansPanel initialInstanceId="i1" onClose={() => {}} />);
  await screen.findByRole("option", { name: "DEV" });
  fireEvent.click(screen.getByLabelText("Package"));
  const sel = await screen.findByRole("combobox", { name: "Package" });
  await screen.findByRole("option", { name: "PkgB" });
  fireEvent.change(sel, { target: { value: "PkgB" } });
  fireEvent.click(screen.getByRole("button", { name: /Start scan/ }));
  await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ instance_id: "i1", kind: "package", package: "PkgB" }));
});

test("cancel gives immediate feedback and shows live status details", async () => {
  const running: ScanOut = {
    ...base,
    progress: {
      phase: "scanning", packages_total: 4, packages_done: 1, current_package: "A",
      in_progress: ["A", "B"], activity: "list_package_assets (attempt 1/3) - 12s", updated_at: new Date().toISOString(),
    },
  };
  let cancelled = false;
  stubFetch((r) => {
    if (r.path === "/api/instances") return [instance];
    if (r.method === "POST" && r.path.endsWith("/cancel")) { cancelled = true; return running; }
    if (r.path.startsWith("/api/scans?")) return { items: [running], total: 1, limit: 25, offset: 0 };
    if (r.path.startsWith("/api/scans/s1")) return running;
    return {};
  });
  renderWithClient(<ScansPanel initialInstanceId="i1" onClose={() => {}} />);
  expect(await screen.findByText(/list_package_assets \(attempt 1\/3\)/)).toBeInTheDocument();
  expect(screen.getByText("A, B")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Cancel scan/ }));
  await waitFor(() => expect(cancelled).toBe(true));
  expect(await screen.findByRole("button", { name: /Cancelling/ })).toBeDisabled();
  expect(await screen.findByRole("status")).toHaveTextContent(/Cancel requested/);
});

function codeStub() {
  return stubFetch((r) => {
    if (r.path === "/api/instances") return [instance];
    if (r.method === "POST" && r.path === "/api/scans") return { ...base, kind: "code" };
    if (r.path.startsWith("/api/scans?")) return { items: [], total: 0, limit: 25, offset: 0 };
    if (r.path.includes("/packages")) return { items: [{ id: "1", name: "PkgA" }, { id: "2", name: "PkgB" }], total: 2, limit: 500, offset: 0 };
    return {};
  });
}
const posted = (calls: { method: string; body?: unknown }[]) => calls.find((c) => c.method === "POST")?.body;

test("Re-scan code only follows the scan type: Full = all, Incremental = changed packages, Package = one package", async () => {
  let calls = codeStub();
  const { unmount } = renderWithClient(<ScansPanel initialInstanceId="i1" onClose={() => {}} />);
  await screen.findByRole("option", { name: "DEV" });
  fireEvent.click(screen.getByLabelText("Full"));
  fireEvent.click(screen.getByRole("button", { name: /Re-scan code only/ }));
  await waitFor(() => expect(posted(calls)).toEqual({ instance_id: "i1", kind: "code" }));
  unmount();

  calls = codeStub();
  renderWithClient(<ScansPanel initialInstanceId="i1" onClose={() => {}} />);
  await screen.findByRole("option", { name: "DEV" });
  fireEvent.click(screen.getByRole("button", { name: /Re-scan code only/ })); // default type: incremental
  await waitFor(() => expect(posted(calls)).toEqual({ instance_id: "i1", kind: "code_incremental" }));
});

test("Re-scan code only with the Package type scans just the chosen package", async () => {
  const calls = codeStub();
  renderWithClient(<ScansPanel initialInstanceId="i1" onClose={() => {}} />);
  await screen.findByRole("option", { name: "DEV" });
  fireEvent.click(screen.getByLabelText("Package"));
  await screen.findByRole("option", { name: "PkgB" });
  fireEvent.change(screen.getByLabelText("Package", { selector: "select" }), { target: { value: "PkgB" } });
  fireEvent.click(screen.getByRole("button", { name: /Re-scan code only/ }));
  await waitFor(() => expect(posted(calls)).toEqual({ instance_id: "i1", kind: "code", package: "PkgB" }));
});

test("a finished scan shows a compact timing line", async () => {
  const done: ScanOut = {
    ...base, status: "succeeded", complete: true, ended_at: "2026-01-01T00:01:00Z", duration_s: 60,
    progress: {
      phase: "done", packages_total: 4, packages_done: 4, current_package: null, concurrency: 4,
      timing: { listing_s: 0.2, read_parse_s: 12.4, read_parse_wall_s: 4.1, persist_s: 8, dependencies_s: 3, removal_s: 0.1, files_opened: 120000, bytes_read: 63000000 },
    },
  };
  stubFetch((r) => {
    if (r.path === "/api/instances") return [instance];
    if (r.path.startsWith("/api/scans?")) return { items: [done], total: 1, limit: 25, offset: 0 };
    if (r.path.startsWith("/api/scans/s1")) return done;
    return {};
  });
  renderWithClient(<ScansPanel initialInstanceId="i1" onClose={() => {}} />);
  const line = await screen.findByTestId("scan-timing");
  expect(line).toHaveTextContent("Timing: listing 0.2 s, read 12 s (4.1 s elapsed), save 8.0 s, dependencies 3.0 s, removal 0.1 s");
  expect(line).toHaveTextContent("120,000 files, 60.1 MB read · 4 in parallel");
});
