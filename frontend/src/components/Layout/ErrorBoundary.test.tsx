import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import ErrorBoundary from "./ErrorBoundary";

function Boom(): never {
  throw new Error("kaboom");
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("a render error shows a message with a reload action instead of a blank page", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  render(<ErrorBoundary><Boom /></ErrorBoundary>);
  expect(screen.getByRole("alert")).toHaveTextContent("kaboom");
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).toHaveBeenCalled();
});
