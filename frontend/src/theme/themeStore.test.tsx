import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEY } from "./themes";

type Listener = (e: { matches: boolean }) => void;
interface FakeMq { matches: boolean; listeners: Set<Listener>; addEventListener: ReturnType<typeof vi.fn>; removeEventListener: ReturnType<typeof vi.fn> }

function installMatchMedia(dark: boolean): FakeMq {
  const mq: FakeMq = {
    matches: dark,
    listeners: new Set(),
    addEventListener: vi.fn((_: string, l: Listener) => mq.listeners.add(l)),
    removeEventListener: vi.fn((_: string, l: Listener) => mq.listeners.delete(l)),
  };
  vi.stubGlobal("matchMedia", vi.fn(() => mq));
  window.matchMedia = globalThis.matchMedia;
  return mq;
}
const flip = (mq: FakeMq, dark: boolean) => { mq.matches = dark; mq.listeners.forEach((l) => l({ matches: dark })); };

/** The store keeps module state, so every test gets a fresh copy. */
async function load() {
  vi.resetModules();
  return import("./themeStore");
}

beforeEach(() => { localStorage.clear(); document.documentElement.removeAttribute("data-theme"); });
afterEach(() => { vi.unstubAllGlobals(); delete (window as { matchMedia?: unknown }).matchMedia; vi.restoreAllMocks(); });

describe("theme store", () => {
  it("defaults to System, which follows the OS scheme", async () => {
    installMatchMedia(false);
    const s = await load();
    expect(s.themeStore.getState()).toMatchObject({ pref: "system", id: "light" });
    installMatchMedia(true);
    const s2 = await load();
    expect(s2.themeStore.getState()).toMatchObject({ pref: "system", id: "dark" });
  });

  it("resolves System to Dark when matchMedia is unavailable", async () => {
    const s = await load();
    expect(s.themeStore.getState().id).toBe("dark");
  });

  it("persists the choice and restores it", async () => {
    installMatchMedia(false);
    const s = await load();
    s.themeStore.setPref("mocha");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("mocha");
    expect(s.themeStore.getState()).toMatchObject({ pref: "mocha", id: "mocha" });
    const again = await load();
    expect(again.themeStore.getState().id).toBe("mocha");
  });

  it.each(["", "nope", "{\"a\":1}", "SYSTEM"])("falls back to System for corrupt stored value %j", async (junk) => {
    installMatchMedia(true);
    localStorage.setItem(STORAGE_KEY, junk);
    const s = await load();
    expect(s.themeStore.getState()).toMatchObject({ pref: "system", id: "dark" });
  });

  it("tolerates unavailable storage (read and write)", async () => {
    installMatchMedia(false);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    const s = await load();
    expect(s.themeStore.getState().pref).toBe("system");
    expect(() => s.themeStore.setPref("latte")).not.toThrow();
    expect(s.themeStore.getState().id).toBe("latte");
  });

  it("exposes the real OS scheme independently of the chosen theme", async () => {
    const mq = installMatchMedia(true);
    const s = await load();
    s.themeStore.setPref("latte");
    expect(s.themeStore.getState()).toMatchObject({ id: "latte", os: "dark" });
    const { unmount } = renderHook(() => s.useThemeSync());
    act(() => flip(mq, false));
    expect(s.themeStore.getState()).toMatchObject({ id: "latte", os: "light" });
    unmount();
  });

  it("notifies subscribers only when the effective theme changes", async () => {
    installMatchMedia(false);
    const s = await load();
    const fn = vi.fn();
    const off = s.themeStore.subscribe(fn);
    s.themeStore.setPref("dark");
    s.themeStore.setPref("dark");
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    s.themeStore.setPref("light");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("useThemeSync", () => {
  it("writes data-theme and follows OS changes only while System is selected, then cleans up", async () => {
    const mq = installMatchMedia(false);
    const s = await load();
    const { unmount } = renderHook(() => s.useThemeSync());
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(mq.listeners.size).toBe(1);

    act(() => flip(mq, true));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    act(() => s.themeStore.setPref("latte"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("latte");
    act(() => flip(mq, false));
    act(() => flip(mq, true));
    expect(document.documentElement.getAttribute("data-theme")).toBe("latte"); // explicit choice wins

    act(() => s.themeStore.setPref("system"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    unmount();
    expect(mq.listeners.size).toBe(0);
    expect(mq.removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
  });

  it("follows the choice made in another tab (storage event)", async () => {
    installMatchMedia(false);
    const s = await load();
    renderHook(() => s.useThemeSync());
    localStorage.setItem(STORAGE_KEY, "frappe");
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY })); });
    expect(document.documentElement.getAttribute("data-theme")).toBe("frappe");
  });

  it("works without matchMedia", async () => {
    const s = await load();
    const { unmount } = renderHook(() => s.useThemeSync());
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(() => unmount()).not.toThrow();
  });
});
