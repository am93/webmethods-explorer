import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import { selectionStore } from "../../stores/selectionStore";
import EntityDetails, { fmtDate } from "./index";

const base = {
  id: "a1", instance_id: "i", package_name: "P", qualified_name: "ns:thing", namespace_path: "ns", name: "thing", asset_type: "flow",
  subtype: null, display_name: null, description: "Does things", visibility: null, deprecated: false, version: "2.1", tags: ["t1"],
  checksum: "abc123", first_discovered_at: null, last_scanned_at: null, last_modified_at: null, extraction_status: "ok",
  extraction_error: null, references_error: null, dependents_error: null,
};
const dep = (id: string, target: string | null, confidence: string, extra = {}) => ({
  id, source_asset_id: "a1", target_asset_id: target, source_package: "P", target_package: "P", target_ref: null,
  relationship_type: "references", discovery_method: confidence, evidence_source: null, confidence,
  resolution_status: target ? "resolved" : "unresolved", extracted_at: null, evidence: null, ...extra,
});

function stub(asset: object, out: unknown, inc: unknown) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/outgoing")) return typeof out === "number" ? new Response("x", { status: out }) : new Response(JSON.stringify(out));
    if (url.includes("/incoming")) return new Response(JSON.stringify(inc));
    const m = /\/api\/assets\/(.+)$/.exec(url)!;
    const id = decodeURIComponent(m[1]);
    if (id === "a1") return new Response(JSON.stringify(asset));
    return new Response(JSON.stringify({ ...base, id, name: `n-${id}`, qualified_name: `ns:n-${id}` }));
  }));
}
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><EntityDetails /></QueryClientProvider>);

beforeEach(() => selectionStore.reset());
afterEach(() => vi.unstubAllGlobals());

test("empty state", () => {
  stub(base, { items: [], truncated: false }, { items: [], truncated: false });
  mount();
  expect(screen.getByText(/Select a package or an asset/)).toBeInTheDocument();
});

test("renders metadata and dependencies with confidence; inferred is never shown as confirmed", async () => {
  stub(base, { items: [dep("d1", "b1", "server_reported"), dep("d2", "b2", "inferred"), dep("d3", null, "unresolved", { target_ref: "ext:thing" })], truncated: false },
    { items: [dep("d4", "a1", "static", { source_asset_id: "c1" })], truncated: false });
  selectionStore.focusAsset("a1");
  mount();
  expect(await screen.findByText("Does things")).toBeInTheDocument();
  expect(screen.getByText("2.1")).toBeInTheDocument();
  expect(screen.getByText("abc123")).toBeInTheDocument();
  const deps = await screen.findByRole("region", { name: "Dependencies" });
  expect(await within(deps).findByText("n-b1")).toBeInTheDocument();
  expect(within(deps).getByText("server reported")).toBeInTheDocument();
  expect(within(deps).getByText("inferred")).toBeInTheDocument();
  expect(within(deps).queryAllByText("server reported")).toHaveLength(1);
  expect(within(deps).getByText("ext:thing")).toBeInTheDocument();
  const dents = screen.getByRole("region", { name: "Dependents" });
  expect(await within(dents).findByText("n-c1")).toBeInTheDocument();
  // click-to-navigate
  (await within(deps).findByText("n-b1")).click();
  expect(selectionStore.getState().activeAssetId).toBe("b1");
});

test("shows extraction, references and dependents errors and warns that empty is not absence", async () => {
  stub({ ...base, extraction_status: "error", extraction_error: "bad ndf", references_error: "refs 403", dependents_error: "deps 500" },
    { items: [], truncated: false }, { items: [], truncated: false });
  selectionStore.focusAsset("a1");
  mount();
  expect(await screen.findByText("bad ndf")).toBeInTheDocument();
  expect(screen.getByText("refs 403")).toBeInTheDocument();
  expect(screen.getByText("deps 500")).toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByText(/absence is not evidence/)).toHaveLength(2));
});

test("dependency fetch failure is surfaced", async () => {
  stub(base, 500, { items: [], truncated: false });
  selectionStore.focusAsset("a1");
  mount();
  expect(await screen.findByText(/Failed to load dependencies/)).toBeInTheDocument();
});

test("renders an asset whose nullable fields are null (as from a real scan)", async () => {
  stub({ ...base, tags: null, deprecated: null, description: null, version: null, checksum: null },
    { items: [], truncated: false }, { items: [], truncated: false });
  selectionStore.focusAsset("a1");
  mount();
  expect(await screen.findByText("ns:thing")).toBeInTheDocument();
});

test("package details show version, counts and coverage; adding the package puts a package seed on the graph", async () => {
  const pkg = {
    id: "p1", name: "AcmePkg", version: "2.3", enabled: false, description: "Orders stuff", asset_count: 3,
    last_scanned_at: null, coverage: { assets_total: 3, assets_with_dependency_errors: 1, ratio: 0.66 },
  };
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    if (url.includes("with_errors=true")) {
      const bad = { ...base, id: "bad1", qualified_name: "ns:broken", extraction_status: "error", extraction_error: "bad ndf", references_error: "refs 403" };
      return new Response(JSON.stringify({ items: [bad], total: 1, limit: 200, offset: 0 }));
    }
    return new Response(JSON.stringify({ items: [pkg], total: 1, limit: 500, offset: 0 }));
  }));
  selectionStore.setInstance("i");
  selectionStore.setActivePackage("AcmePkg");
  mount();
  expect(await screen.findByRole("heading", { name: "AcmePkg" })).toBeInTheDocument();
  expect(screen.getByText("2.3")).toBeInTheDocument();
  expect(screen.getByText(/1 of 3 assets have incomplete dependency information/)).toBeInTheDocument();
  expect(screen.getByText("disabled")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Add package to graph/ }));
  expect(selectionStore.getState().addRequest?.assetIds).toEqual(["pkg:AcmePkg"]);
  expect(screen.getByRole("status")).toHaveTextContent(/packages it depends on and the packages that depend on it/);
  // the assets with problems are listed, with their reasons, and open on click
  expect(await screen.findByText("Assets with problems (1)")).toBeInTheDocument();
  expect(screen.getByText("ns:broken")).toBeInTheDocument();
  expect(screen.getByText(/extraction error: bad ndf · references: refs 403/)).toBeInTheDocument();
  expect(urls.filter((u) => u.includes("/assets")).every((u) => u.includes("package=AcmePkg"))).toBe(true);
  fireEvent.click(screen.getByTitle("ns:broken"));
  expect(selectionStore.getState().activeAssetId).toBe("bad1");
});

test("shows the last change date and the tickets; clicking a ticket sets the Ticket filter", async () => {
  stub({ ...base, last_change_date: "2026-12-07", tickets: ["XYZ-1234", "XYZ-2000"] }, { items: [], truncated: false }, { items: [], truncated: false });
  selectionStore.focusAsset("a1");
  mount();
  expect(await screen.findByText("Last change")).toBeInTheDocument();
  expect(screen.getByText(new Date(2026, 11, 7).toLocaleDateString())).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Filter by ticket XYZ-2000" }));
  expect(selectionStore.getState().ticketFilter).toBe("XYZ-2000");
});

test("no change info: Last change is hidden, Tickets shows '-' like Tags", async () => {
  stub({ ...base, last_change_date: null, tickets: [], tags: [] }, { items: [], truncated: false }, { items: [], truncated: false });
  selectionStore.focusAsset("a1");
  mount();
  expect(await screen.findByText("Does things")).toBeInTheDocument();
  expect(screen.queryByText("Last change")).toBeNull();
  const label = screen.getByText("Tickets");
  expect(label.nextElementSibling).toHaveTextContent(/^-$/);
  expect(screen.queryByRole("button", { name: /Filter by ticket/ })).toBeNull();
});

const PKG = {
  id: "p1", name: "AcmePkg", version: "2.3", enabled: true, description: null, asset_count: 3,
  last_scanned_at: null, coverage: { assets_total: 3, assets_with_dependency_errors: 0, ratio: 1 },
};

function stubPackage(tickets: { ticket: string; asset_count: number }[] | number) {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    if (url.includes("/packages/AcmePkg/tickets")) {
      return typeof tickets === "number"
        ? new Response("boom", { status: tickets })
        : new Response(JSON.stringify({ package: "AcmePkg", tickets }));
    }
    if (url.includes("with_errors=true")) return new Response(JSON.stringify({ items: [], total: 0, limit: 200, offset: 0 }));
    return new Response(JSON.stringify({ items: [PKG], total: 1, limit: 500, offset: 0 }));
  }));
  selectionStore.setInstance("i");
  selectionStore.setActivePackage("AcmePkg");
  return urls;
}

test("package details list the distinct tickets of the package with entity counts; a click sets the Ticket filter", async () => {
  const urls = stubPackage([{ ticket: "XYZ-2", asset_count: 1 }, { ticket: "XYZ-1234", asset_count: 3 }]);
  mount();
  const sec = await screen.findByRole("region", { name: "Change tickets" });
  const chip = await within(sec).findByRole("button", { name: "Show only packages and assets with XYZ-1234 (3 entities in this package)" });
  expect(chip).toHaveTextContent("XYZ-1234 · 3");
  expect(within(sec).getByRole("button", { name: "Show only packages and assets with XYZ-2 (1 entity in this package)" })).toHaveTextContent("XYZ-2 · 1");
  expect(within(sec).getByText("Change tickets (2)")).toBeInTheDocument();
  // server order (natural) is kept
  expect(within(sec).getAllByRole("button").map((b) => b.textContent)).toEqual(["XYZ-2 · 1", "XYZ-1234 · 3"]);
  fireEvent.click(chip);
  expect(selectionStore.getState().ticketFilter).toBe("XYZ-1234");
  expect(selectionStore.getState().activePackage).toBe("AcmePkg"); // the package stays selected
  expect(urls.some((u) => u.endsWith("/api/instances/i/packages/AcmePkg/tickets"))).toBe(true);
});

test("package details: empty state when the package has no tickets", async () => {
  stubPackage([]);
  mount();
  expect(await screen.findByText("No change tickets found in this package.")).toBeInTheDocument();
  expect(screen.getByText("Change tickets (0)")).toBeInTheDocument();
});

test("package details: a failed ticket request is shown, not hidden", async () => {
  stubPackage(500);
  mount();
  expect(await screen.findByText(/Could not load the tickets/)).toBeInTheDocument();
});

test("package details cap the tickets at 30 with a '+N more' expander", async () => {
  stubPackage(Array.from({ length: 34 }, (_, i) => ({ ticket: `XYZ-${i + 1}`, asset_count: 1 })));
  mount();
  const sec = await screen.findByRole("region", { name: "Change tickets" });
  await within(sec).findByText("Change tickets (34)");
  expect(within(sec).getAllByRole("button", { name: /^Show only packages/ })).toHaveLength(30);
  fireEvent.click(within(sec).getByRole("button", { name: "+4 more" }));
  expect(within(sec).getAllByRole("button", { name: /^Show only packages/ })).toHaveLength(34);
  fireEvent.click(within(sec).getByRole("button", { name: "Show fewer" }));
  expect(within(sec).getAllByRole("button", { name: /^Show only packages/ })).toHaveLength(30);
});

test("fmtDate shows an ISO date as a local calendar date", () => {
  expect(fmtDate("2026-12-07")).toBe(new Date(2026, 11, 7).toLocaleDateString());
  expect(fmtDate(null)).toBe("-");
  expect(fmtDate("garbage")).toBe("garbage");
});
