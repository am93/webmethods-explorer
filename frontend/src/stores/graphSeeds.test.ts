import { describe, expect, it } from "vitest";
import { applyAddRequest, emptySeeds, seedLabels, selectionFor, ticketSeed, withPackages } from "./graphSeeds";
import { buildRequest, initialGraphState } from "./graphStore";

describe("graph seeds", () => {
  it("a package goes to package level, so the request is package-level with both directions", () => {
    const s = applyAddRequest(emptySeeds, ["pkg:Acme"]);
    expect(s).toMatchObject({ packages: ["Acme"], assets: [], view: "package" });
    const req = buildRequest("i1", selectionFor(s), initialGraphState);
    expect(req).toMatchObject({ level: "package", seeds: ["Acme"], direction: "both", depth: 1 });
  });

  it("assets go to asset level and are not mixed into package seeds", () => {
    const s = applyAddRequest(applyAddRequest(emptySeeds, ["pkg:Acme"]), ["a1", "a2"]);
    expect(s.view).toBe("asset");
    expect(buildRequest("i1", selectionFor(s), initialGraphState)).toMatchObject({ level: "entity", seeds: ["a1", "a2"] });
    // switching view back shows the packages again
    expect(buildRequest("i1", selectionFor({ ...s, view: "package" }), initialGraphState)).toMatchObject({
      level: "package", seeds: ["Acme"],
    });
  });

  it("de-duplicates and merges packages resolved from assets", () => {
    let s = applyAddRequest(emptySeeds, ["pkg:A", "pkg:A", "pkg:B"]);
    expect(s.packages).toEqual(["A", "B"]);
    s = withPackages(s, ["B", "C"]);
    expect(s.packages).toEqual(["A", "B", "C"]);
    expect(withPackages(s, ["A"])).toBe(s); // unchanged -> same reference, no re-render
  });

  it("a ticket seed stays at package level, next to the bare package names, and is never an asset id", () => {
    let s = applyAddRequest(emptySeeds, ["pkg:Acme"]);
    s = applyAddRequest(s, [ticketSeed("xyz-1234 ")]);
    expect(s).toMatchObject({ packages: ["Acme"], tickets: ["XYZ-1234"], assets: [], view: "package" });
    expect(selectionFor(s)).toEqual(["pkg:Acme", "ticket:XYZ-1234"]);
    expect(buildRequest("i1", selectionFor(s), initialGraphState)).toMatchObject({
      level: "package", seeds: ["Acme", "ticket:XYZ-1234"],
    });
    // a ticket alone is a package-level request too
    expect(buildRequest("i1", ["ticket:XYZ-1234"], initialGraphState)).toMatchObject({ level: "package", seeds: ["ticket:XYZ-1234"] });
  });

  it("ticket seeds are de-duplicated case-insensitively, blank ones are dropped, and they survive the asset view", () => {
    let s = applyAddRequest(emptySeeds, ["ticket:XYZ-1234", "ticket:xyz-1234", "ticket:  "]);
    expect(s.tickets).toEqual(["XYZ-1234"]);
    s = applyAddRequest(s, ["a1"]);
    expect(s.view).toBe("asset");
    expect(selectionFor(s)).toEqual(["a1"]);
    expect(selectionFor({ ...s, view: "package" })).toEqual(["ticket:XYZ-1234"]);
    expect(withPackages(s, ["X"]).tickets).toEqual(["XYZ-1234"]);
  });

  it("labels ticket seeds as 'Ticket <T>', not as a package called 'ticket:...'", () => {
    const s = applyAddRequest(emptySeeds, ["pkg:Acme", "ticket:XYZ-1234"]);
    expect(seedLabels(s)).toEqual(["Acme", "Ticket XYZ-1234"]);
  });
});
