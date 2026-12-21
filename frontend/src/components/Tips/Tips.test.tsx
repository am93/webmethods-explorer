import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { TIPS, pickTip, type Tip } from "./tips";
import TipOfTheDay from "./TipOfTheDay";
import TipsSetting from "./TipsSetting";
import { DEFAULT_TIPS_ENABLED, TIPS_STORAGE_KEY, readTipsEnabled, tipsStore } from "./tipsStore";

const setStored = (v: string | null) => {
  if (v === null) localStorage.removeItem(TIPS_STORAGE_KEY);
  else localStorage.setItem(TIPS_STORAGE_KEY, v);
  act(() => tipsStore.refresh());
};
const card = () => screen.queryByRole("complementary", { name: "Tip of the day" });
const shown = () => card()?.querySelector("[data-tip-id]")?.getAttribute("data-tip-id");

const FEW: Tip[] = [
  { id: "a", category: "general", text: "Tip A" },
  { id: "b", category: "shortcut", text: "Tip B", keys: ["Ctrl/Cmd", "A"] },
  { id: "c", category: "graph", text: "Tip C" },
];

beforeEach(() => setStored("on"));

describe("tip list", () => {
  it("has unique ids, non-empty texts and enough tips per category", () => {
    const ids = TIPS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of TIPS) {
      expect(t.id).toMatch(/^[a-z0-9-]+$/);
      expect(t.text.trim().length).toBeGreaterThan(20);
      if (t.keys) expect(t.keys.every((k) => k.trim().length > 0)).toBe(true);
    }
    expect(TIPS.length).toBeGreaterThanOrEqual(20);
    expect(TIPS.filter((t) => t.category === "shortcut").length).toBeGreaterThanOrEqual(5);
    expect(TIPS.filter((t) => t.category === "graph").length).toBeGreaterThanOrEqual(5);
  });

  it("uses only generic example tickets", () => {
    for (const t of TIPS) {
      for (const m of t.text.match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? []) expect(m).toBe("XYZ-1234");
    }
  });

  it("picks with the injected random source and stays in range", () => {
    expect(pickTip(FEW, () => 0).id).toBe("a");
    expect(pickTip(FEW, () => 0.5).id).toBe("b");
    expect(pickTip(FEW, () => 0.999).id).toBe("c");
    expect(pickTip(FEW, () => 1).id).toBe("c");
  });
});

describe("tip store", () => {
  it("is off by default under vitest and follows storage, ignoring junk", () => {
    expect(DEFAULT_TIPS_ENABLED).toBe(false);
    localStorage.removeItem(TIPS_STORAGE_KEY);
    expect(readTipsEnabled()).toBe(false);
    localStorage.setItem(TIPS_STORAGE_KEY, "on");
    expect(readTipsEnabled()).toBe(true);
    localStorage.setItem(TIPS_STORAGE_KEY, "junk");
    expect(readTipsEnabled()).toBe(DEFAULT_TIPS_ENABLED);
  });
});

describe("tip of the day", () => {
  it("shows the randomly chosen tip with its keys, as a labelled region that does not take focus", () => {
    render(<TipOfTheDay tips={FEW} rng={() => 0.5} />);
    expect(card()).toBeInTheDocument();
    expect(shown()).toBe("b");
    expect(screen.getByText("Tip B")).toBeInTheDocument();
    expect(screen.getByText("Ctrl/Cmd")).toBeInTheDocument();
    expect(card()!.contains(document.activeElement)).toBe(false);
  });

  it("keeps the same tip on re-render and moves on with Next tip", () => {
    const { rerender } = render(<TipOfTheDay tips={FEW} rng={() => 0} />);
    rerender(<TipOfTheDay tips={FEW} rng={() => 0.9} />);
    expect(shown()).toBe("a");
    fireEvent.click(screen.getByRole("button", { name: "Next tip" }));
    expect(shown()).toBe("b");
    fireEvent.click(screen.getByRole("button", { name: "Next tip" }));
    fireEvent.click(screen.getByRole("button", { name: "Next tip" }));
    expect(shown()).toBe("a");
  });

  it("closes with the X and stays enabled for the next start", () => {
    render(<TipOfTheDay tips={FEW} rng={() => 0} />);
    fireEvent.click(screen.getByRole("button", { name: "Close tip" }));
    expect(card()).toBeNull();
    expect(localStorage.getItem(TIPS_STORAGE_KEY)).toBe("on");
  });

  it("closes with Escape when focus is inside, and with the keyboard on the X", () => {
    const first = render(<TipOfTheDay tips={FEW} rng={() => 0} />);
    const x = screen.getByRole("button", { name: "Close tip" });
    x.focus();
    expect(document.activeElement).toBe(x);
    fireEvent.keyDown(x, { key: "Escape" });
    expect(card()).toBeNull();
    first.unmount();

    render(<TipOfTheDay tips={FEW} rng={() => 0} />);
    const next = screen.getByRole("button", { name: "Next tip" });
    next.focus();
    fireEvent.keyDown(next, { key: "Enter" }); // not a close key
    expect(card()).not.toBeNull();
    fireEvent.keyDown(next, { key: "Escape" });
    expect(card()).toBeNull();
  });

  it("Escape outside the card does nothing to it", () => {
    render(<><button>outside</button><TipOfTheDay tips={FEW} rng={() => 0} /></>);
    const outside = screen.getByRole("button", { name: "outside" });
    outside.focus();
    fireEvent.keyDown(outside, { key: "Escape" });
    expect(card()).not.toBeNull();
  });

  it("Don't show tips again hides it and persists the setting", () => {
    render(<TipOfTheDay tips={FEW} rng={() => 0} />);
    fireEvent.click(screen.getByRole("button", { name: /Don.t show tips again/ }));
    expect(card()).toBeNull();
    expect(localStorage.getItem(TIPS_STORAGE_KEY)).toBe("off");
    expect(tipsStore.getEnabled()).toBe(false);
  });

  it("shows nothing when disabled", () => {
    setStored("off");
    render(<TipOfTheDay tips={FEW} rng={() => 0} />);
    expect(card()).toBeNull();
  });

  it("re-enabling in the settings shows the tip at the next load, not in the current one", () => {
    setStored("off");
    const app = render(<><TipsSetting /><TipOfTheDay tips={FEW} rng={() => 0} /></>);
    const box = screen.getByRole("checkbox", { name: "Show tip of the day" });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(box).toBeChecked();
    expect(localStorage.getItem(TIPS_STORAGE_KEY)).toBe("on");
    expect(card()).toBeNull(); // current session unchanged
    app.unmount();
    render(<TipOfTheDay tips={FEW} rng={() => 0} />); // next load
    expect(card()).not.toBeNull();
  });

  it("turning the setting off hides a visible tip", () => {
    render(<><TipsSetting /><TipOfTheDay tips={FEW} rng={() => 0} /></>);
    expect(card()).not.toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show tip of the day" }));
    expect(card()).toBeNull();
    expect(localStorage.getItem(TIPS_STORAGE_KEY)).toBe("off");
    fireEvent.click(screen.getByRole("checkbox", { name: "Show tip of the day" })); // on again: next start only
    expect(card()).toBeNull();
  });

  it("all controls are buttons reachable by keyboard", () => {
    render(<TipOfTheDay tips={FEW} rng={() => 0} />);
    const buttons = card()!.querySelectorAll("button");
    expect([...buttons].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Close tip", "Next tip", "Don't show tips again"]);
    for (const b of buttons) expect(b.tabIndex).toBe(0);
  });
});
