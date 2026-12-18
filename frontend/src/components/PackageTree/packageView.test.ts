import { describe, expect, it } from "vitest";
import type { PackageOut } from "../../api/inventoryTypes";
import { defaultPackageView, filterSortPackages } from "./packageView";

const pkg = (name: string, o: Partial<PackageOut> = {}): PackageOut => ({
  id: name, name, version: "1.0", enabled: true, description: null, asset_count: 0, last_scanned_at: "2026-12-18T08:00:00",
  coverage: { assets_total: 0, assets_with_dependency_errors: 0, ratio: 1 }, ...o,
});
const names = (l: PackageOut[]) => l.map((p) => p.name);

const data = [
  pkg("pkg10", { asset_count: 5, version: "2.0", last_scanned_at: "2026-12-18T09:00:00" }),
  pkg("Pkg2", { asset_count: 50, version: "10.1", last_scanned_at: null, enabled: false }),
  pkg("alpha", { asset_count: 5, version: null, coverage: { assets_total: 5, assets_with_dependency_errors: 3, ratio: 0.4 } }),
];

describe("filterSortPackages", () => {
  it("sorts by name naturally and case-insensitively, both directions", () => {
    expect(names(filterSortPackages(data, defaultPackageView))).toEqual(["alpha", "Pkg2", "pkg10"]);
    expect(names(filterSortPackages(data, { ...defaultPackageView, dir: "desc" }))).toEqual(["pkg10", "Pkg2", "alpha"]);
  });
  it("sorts by asset count with ties by name", () => {
    expect(names(filterSortPackages(data, { ...defaultPackageView, sort: "assets", dir: "desc" }))).toEqual(["Pkg2", "alpha", "pkg10"]);
  });
  it("sorts by date; never-scanned packages are last in both directions", () => {
    expect(names(filterSortPackages(data, { ...defaultPackageView, sort: "scanned", dir: "desc" }))).toEqual(["pkg10", "alpha", "Pkg2"]);
    expect(names(filterSortPackages(data, { ...defaultPackageView, sort: "scanned", dir: "asc" }))).toEqual(["alpha", "pkg10", "Pkg2"]);
  });
  it("sorts versions naturally (10.1 after 2.0) and puts missing versions last", () => {
    expect(names(filterSortPackages(data, { ...defaultPackageView, sort: "version" }))).toEqual(["pkg10", "Pkg2", "alpha"]);
  });
  it("sorts by dependency issues", () => {
    expect(filterSortPackages(data, { ...defaultPackageView, sort: "issues", dir: "desc" })[0].name).toBe("alpha");
  });
  it("filters by name substring and by status", () => {
    expect(names(filterSortPackages(data, { ...defaultPackageView, text: " PKG " }))).toEqual(["Pkg2", "pkg10"]);
    expect(names(filterSortPackages(data, { ...defaultPackageView, status: "disabled" }))).toEqual(["Pkg2"]);
    expect(names(filterSortPackages(data, { ...defaultPackageView, status: "enabled" }))).toEqual(["alpha", "pkg10"]);
    expect(names(filterSortPackages(data, { ...defaultPackageView, status: "issues" }))).toEqual(["alpha"]);
    expect(names(filterSortPackages(data, { ...defaultPackageView, status: "never_scanned" }))).toEqual(["Pkg2"]);
  });
  it("does not mutate its input", () => {
    const copy = [...data];
    filterSortPackages(data, { ...defaultPackageView, sort: "assets" });
    expect(data).toEqual(copy);
  });
});
