import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import type { GraphNode } from "../api/graphTypes";
import { useGraph } from "./useGraph";

vi.mock("../components/DependencyGraph/layout", () => ({ layoutGraph: async () => ({}) }));

const acme: GraphNode = { id: "pkg:Acme", kind: "package", label: "Acme", package: "Acme", expandable: true, expanded: false };
const empty = { nodes: [], edges: [], truncated: false, stats: { nodes: 0, edges: 0, unresolved: 0 } };

function stubGraphApi() {
  const bodies: { seeds: string[]; level: string; direction: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(empty));
  }));
  return bodies;
}

afterEach(() => vi.unstubAllGlobals());

async function lookupSeeds(selection: string[], extraReferences: string[]) {
  const bodies = stubGraphApi();
  const { result } = renderHook(() => useGraph({ instanceId: "i1", selection, mock: false, extraReferences }));
  await waitFor(() => expect(bodies.length).toBe(1)); // the primary load
  await act(() => result.current.expandRelated(acme, "outgoing"));
  expect(bodies.length).toBe(2);
  expect(bodies[1]).toMatchObject({ level: "package", direction: "outgoing" });
  return bodies[1].seeds;
}

test("expand outgoing on a ticket package looks the neighbours up with the ticket, not the whole package", async () => {
  const seeds = await lookupSeeds(["ticket:XYZ-1234"], ["Acme", "Beta"]);
  expect(seeds).toEqual(["ticket:XYZ-1234"]);
  expect(seeds).not.toContain("Acme");
});

test("expand outgoing on a package that is also a plain seed uses the whole package (the plain seed wins)", async () => {
  expect(await lookupSeeds(["pkg:Acme", "ticket:XYZ-1234"], ["Acme"])).toEqual(["Acme"]);
});

test("expand outgoing on a package that is no reference uses the package itself", async () => {
  expect(await lookupSeeds(["ticket:XYZ-1234"], ["Beta"])).toEqual(["Acme"]);
});
