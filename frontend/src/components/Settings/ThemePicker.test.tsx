import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import ThemePicker from "./ThemePicker";
import { themeStore } from "../../theme/themeStore";
import { STORAGE_KEY, THEMES } from "../../theme/themes";

beforeEach(() => { localStorage.clear(); themeStore.setPref("system"); });

describe("ThemePicker", () => {
  it("offers System plus every theme, with System selected by default", () => {
    render(<ThemePicker />);
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    expect(group).toBeInTheDocument();
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(THEMES.length + 1);
    expect(screen.getByRole("radio", { name: /System/ })).toBeChecked();
    for (const t of THEMES) expect(screen.getByRole("radio", { name: new RegExp(t.label) })).toBeInTheDocument();
  });

  it("applies and persists the chosen theme", () => {
    render(<ThemePicker />);
    fireEvent.click(screen.getByRole("radio", { name: /Catppuccin Mocha/ }));
    expect(themeStore.getState().id).toBe("mocha");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("mocha");
    expect(screen.getByRole("radio", { name: /Catppuccin Mocha/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /System/ })).not.toBeChecked();
  });

  it("announces the group once (no legend duplicating the aria-label)", () => {
    const { container } = render(<ThemePicker />);
    expect(container.querySelector("legend")).toBeNull();
    expect(screen.getAllByRole("radiogroup")).toHaveLength(1);
    expect(screen.getByRole("radiogroup")).toHaveAccessibleName("Theme");
  });

  it("System hint shows the real OS scheme, not the resolved theme", () => {
    render(<ThemePicker />);
    act(() => { themeStore.setSystemDark(true); themeStore.setPref("latte"); });
    expect(screen.getByText("follows your OS, now dark")).toBeInTheDocument();
    act(() => themeStore.setSystemDark(false));
    expect(screen.getByText("follows your OS, now light")).toBeInTheDocument();
    expect(themeStore.getState().id).toBe("latte");
  });

  it("marks the selected option visibly (check icon, thicker accent border)", () => {
    const { container } = render(<ThemePicker />);
    fireEvent.click(screen.getByRole("radio", { name: /Dark/ }));
    expect(container.querySelectorAll("svg.lucide-check")).toHaveLength(1);
    expect(screen.getByRole("radio", { name: /Dark/ }).closest("label")).toHaveClass("border-accent", "border-2");
  });
});
