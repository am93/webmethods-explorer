import { vi } from "vitest";
import { releaseApi } from "./releaseApi";
import { ApiError } from "./http";
import { resetMockRelease } from "../components/ReleaseCheck/mockRelease";

type Call = { url: string; method: string; body: unknown; headers: Record<string, string> };

function stub(status = 200, body: unknown = { tickets: [], total: 0, max_tickets: 200 }) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: (init?.headers ?? {}) as Record<string, string> });
    return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status });
  }));
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

test("pool calls use the documented methods, paths and bodies", async () => {
  const calls = stub();
  await releaseApi.getPool("i 1");
  await releaseApi.replacePool("i1", ["XYZ-1"]);
  await releaseApi.addToPool("i1", ["XYZ-2", "XYZ-3"]);
  expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
    ["GET", "/api/instances/i%201/ticket-pool", undefined],
    ["PUT", "/api/instances/i1/ticket-pool", { tickets: ["XYZ-1"] }],
    ["POST", "/api/instances/i1/ticket-pool", { tickets: ["XYZ-2", "XYZ-3"] }],
  ]);
  expect(calls[1].headers["X-Requested-With"]).toBe("wm-explorer");
});

test("DELETE of one ticket accepts 204 and encodes the ticket", async () => {
  const calls = stub(204);
  await expect(releaseApi.removeFromPool("i1", "XYZ-1234")).resolves.toBeUndefined();
  expect(calls[0]).toMatchObject({ method: "DELETE", url: "/api/instances/i1/ticket-pool/XYZ-1234" });
  expect(calls[0].headers["X-Requested-With"]).toBe("wm-explorer");
});

test("check sends the ticket as a query parameter; a 422 carries the server detail", async () => {
  const calls = stub(422, { detail: "Invalid ticket: expected letters, a dash and digits, e.g. XYZ-1234" });
  const err = await releaseApi.check("i1", "XYZ-1234").catch((e: unknown) => e);
  expect(calls[0]).toMatchObject({ method: "GET", url: "/api/instances/i1/release-check?ticket=XYZ-1234" });
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).detail).toMatch(/Invalid ticket/);
});

test("?mockRelease=1 answers without fetch", async () => {
  resetMockRelease();
  const calls = stub();
  window.history.replaceState(null, "", "/?mockRelease=1");
  const pool = await releaseApi.addToPool("x", ["xyz-1234"]);
  expect(pool.tickets.map((t) => t.ticket)).toContain("XYZ-1234");
  expect(pool.tickets.find((t) => t.ticket === "XYZ-1000")?.asset_count).toBe(0);
  await releaseApi.removeFromPool("x", "XYZ-1234");
  const r = await releaseApi.check("x", "xyz-1234");
  expect(r.ticket).toBe("XYZ-1234");
  expect(r.summary.total).toBe(r.findings.length);
  expect(r.summary.total).toBeGreaterThan(0);
  expect((await releaseApi.check("x", "XYZ-1")).summary.total).toBe(0);
  await expect(releaseApi.check("x", "nope")).rejects.toBeInstanceOf(ApiError);
  expect(calls).toEqual([]);
  resetMockRelease();
});
