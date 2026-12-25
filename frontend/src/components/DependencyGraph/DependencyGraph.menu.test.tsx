import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import DependencyGraph from "./index";

vi.mock("./layout", async (orig) => ({ ...(await orig<typeof import("./layout")>()), layoutGraph: vi.fn(async () => ({})) }));

afterEach(() => vi.unstubAllGlobals());

async function show() {
  const node = { id: "pkg:Acme", kind: "package", label: "Acme", package: "Acme", expandable: true, expanded: false };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ nodes: [node], edges: [], truncated: false }))));
  const { container } = render(<DependencyGraph instanceId="i1" selection={["pkg:Acme"]} mock={false} onSelectNode={() => {}} />);
  const el = await waitFor(() => {
    const found = container.querySelector<HTMLElement>('.react-flow__node[data-id="pkg:Acme"]');
    expect(found).not.toBeNull();
    return found!;
  });
  el.focus();
  expect(el).toHaveFocus();
  return el;
}
const items = () => screen.getAllByRole("menuitem");

test.each([["ContextMenu", false], ["F10", true]])("%s opens the node menu, focus moves through it and Escape returns it", async (key, shiftKey) => {
  const el = await show();
  fireEvent.keyDown(el, { key, shiftKey });
  expect(screen.getByRole("menu")).toBeInTheDocument();
  expect(items()[0]).toHaveFocus();
  fireEvent.keyDown(items()[0], { key: "ArrowDown" });
  expect(items()[1]).toHaveFocus();
  fireEvent.keyDown(items()[1], { key: "End" });
  expect(items().at(-1)).toHaveFocus();
  fireEvent.keyDown(items().at(-1)!, { key: "ArrowDown" });
  expect(items()[0]).toHaveFocus();
  fireEvent.keyDown(items()[0], { key: "Escape" });
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(el).toHaveFocus();
});

test("choosing an item returns focus to the node; a mouse-opened menu takes focus too", async () => {
  const el = await show();
  fireEvent.contextMenu(el);
  expect(items()[0]).toHaveFocus();
  fireEvent.click(screen.getByRole("menuitem", { name: "Show all assets" }));
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(el).toHaveFocus();
});

test("Escape closes the menu when focus has left it", async () => {
  const el = await show();
  fireEvent.contextMenu(el);
  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(el).toHaveFocus();
});
