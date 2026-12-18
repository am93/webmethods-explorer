import { describe, expect, it } from "vitest";
import { applyAddRequest, emptySeeds, selectionFor, withPackages } from "./graphSeeds";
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
});
