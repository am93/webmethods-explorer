import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { vi } from "vitest";
import ResultList from "./ResultList";
import { finding } from "./testData";

const F = [
  finding("shared_package", "Zeta", "z:a", null),
  finding("depends_on_pool_entity", "Beta", "b:y", ["Pool", "p:x"], ["XYZ-7", "XYZ-8"]),
  finding("shared_entity", "Alpha", "a:a", ["Alpha", "a:a"]),
  finding("used_by_pool_package", "Beta", "b:c", ["Other", "o:q"]),
];

function Harness({ onOpen = () => {} }: { onOpen?: (id: string) => void }) {
  const [pkg, setPkg] = useState<string | null>(null);
  return <ResultList findings={F} selectedPackage={pkg} onSelectPackage={setPkg} onOpen={onOpen} />;
}

const headings = () => screen.getAllByRole("button", { expanded: true }).concat(screen.queryAllByRole("button", { expanded: false })).map((b) => b.textContent);

test("groups are labelled, counted and ordered by severity", () => {
  render(<Harness />);
  expect(headings()).toEqual([
    "Same entity changed in both1",
    "New ticket uses a pool entity1",
    "Pool package uses the new ticket1",
    "Same package only1",
  ]);
  const dep = within(screen.getByRole("list", { name: "New ticket uses a pool entity" })).getByRole("listitem");
  expect(dep).toHaveAttribute("tabindex", "0");
  expect(dep).toHaveTextContent("b:y");
  expect(dep).toHaveTextContent("p:x");
  expect(dep).toHaveTextContent("references");
  expect(within(within(dep).getByRole("group", { name: "Pool tickets" })).getByText("XYZ-8")).toBeInTheDocument();
});

test("a group collapses and expands", () => {
  render(<Harness />);
  const h = screen.getByRole("button", { name: /Same package only/ });
  fireEvent.click(h);
  expect(h).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("list", { name: "Same package only" })).toBeNull();
  fireEvent.click(h);
  expect(screen.getByRole("list", { name: "Same package only" })).toBeInTheDocument();
});

test("choosing a package filters and highlights rows; the chip clears it", () => {
  render(<Harness />);
  fireEvent.click(screen.getAllByRole("button", { name: "Pool" })[0]);
  expect(screen.getByText(/Package: Pool \(1\)/)).toBeInTheDocument();
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toHaveAttribute("data-highlighted", "true");
  expect(screen.getByRole("button", { name: "Pool" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Clear package filter" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
  expect(screen.queryByText(/Package:/)).toBeNull();
});

test("Open in explorer passes the entity id", () => {
  const onOpen = vi.fn();
  render(<Harness onOpen={onOpen} />);
  fireEvent.click(screen.getByRole("button", { name: "Open b:y in explorer" }));
  expect(onOpen).toHaveBeenCalledWith("Beta/b:y");
});
