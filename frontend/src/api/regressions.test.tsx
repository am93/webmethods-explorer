import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { ApiError } from "./http";
import { fetchGraph } from "./graphApi";
import { inventoryApi } from "./inventoryApi";
import { parseTs } from "./time";
import { Modal } from "../components/Instances/Modal";

afterEach(() => vi.unstubAllGlobals());

test("timestamps without a timezone are UTC (not local time)", () => {
  expect(parseTs("2026-12-18T07:44:30.200000")?.toISOString()).toBe("2026-12-18T07:44:30.200Z");
  expect(parseTs("2026-12-18T07:44:30Z")?.toISOString()).toBe("2026-12-18T07:44:30.000Z");
  expect(parseTs("2026-12-18T08:44:30+01:00")?.toISOString()).toBe("2026-12-18T07:44:30.000Z");
  expect(parseTs(null)).toBeNull();
  expect(parseTs("not a date")).toBeNull();
});

test("graph and inventory errors carry the backend message", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "graph exploded: db locked" }), { status: 500 })));
  await expect(fetchGraph({} as never)).rejects.toMatchObject({ message: "graph exploded: db locked", status: 500 });
  await expect(inventoryApi.asset("x")).rejects.toBeInstanceOf(ApiError);
});

test("all pages of the package list are read (API caps a page at 500)", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    const offset = Number(/offset=(\d+)/.exec(url)![1]);
    const items = Array.from({ length: Math.min(500, 1200 - offset) }, (_, i) => ({ id: `p${offset + i}`, name: `P${offset + i}` }));
    return new Response(JSON.stringify({ items, total: 1200, limit: 500, offset }));
  }));
  const res = await inventoryApi.listPackages("i1");
  expect(res.items).toHaveLength(1200);
  expect(calls).toHaveLength(3);
});

test("modal keeps Tab inside the dialog", () => {
  render(
    <>
      <button>outside</button>
      <Modal title="T" onClose={() => {}}><input aria-label="a" /><input aria-label="b" /></Modal>
    </>,
  );
  const dialog = screen.getByRole("dialog");
  const close = screen.getByRole("button", { name: /Close T/ });
  const b = screen.getByLabelText("b");
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return this.parentNode; } });
  b.focus();
  fireEvent.keyDown(dialog, { key: "Tab" }); // last -> wraps to first
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true }); // first -> wraps to last
  expect(document.activeElement).toBe(b);
});
