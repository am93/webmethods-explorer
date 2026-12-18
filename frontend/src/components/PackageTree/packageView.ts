import type { PackageOut } from "../../api/inventoryTypes";

export type SortKey = "name" | "assets" | "scanned" | "issues" | "version";
export type SortDir = "asc" | "desc";
export type StatusFilter = "all" | "enabled" | "disabled" | "issues" | "never_scanned";

export interface PackageViewState {
  text: string;
  status: StatusFilter;
  sort: SortKey;
  dir: SortDir;
}
export const defaultPackageView: PackageViewState = { text: "", status: "all", sort: "name", dir: "asc" };

export const SORT_LABEL: Record<SortKey, string> = {
  name: "Name", assets: "Asset count", scanned: "Last scanned", issues: "Dependency issues", version: "Version",
};
export const STATUS_LABEL: Record<StatusFilter, string> = {
  all: "All packages", enabled: "Enabled only", disabled: "Disabled only", issues: "With dependency issues", never_scanned: "Never scanned",
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: PackageOut, b: PackageOut) => collator.compare(a.name, b.name);

function ts(p: PackageOut): number | null {
  if (!p.last_scanned_at) return null;
  // naive timestamps from the backend are UTC
  const s = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(p.last_scanned_at) ? p.last_scanned_at : `${p.last_scanned_at}Z`;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/** Filter (name substring, case-insensitive; status) then sort. Missing values always sort last; ties by name. */
export function filterSortPackages(items: PackageOut[], v: PackageViewState): PackageOut[] {
  const needle = v.text.trim().toLowerCase();
  const kept = items.filter((p) => {
    if (needle && !p.name.toLowerCase().includes(needle)) return false;
    switch (v.status) {
      case "enabled": return p.enabled !== false;
      case "disabled": return p.enabled === false;
      case "issues": return p.coverage.assets_with_dependency_errors > 0;
      case "never_scanned": return !p.last_scanned_at;
      default: return true;
    }
  });
  const sign = v.dir === "asc" ? 1 : -1;
  const num = (get: (p: PackageOut) => number | null) => (a: PackageOut, b: PackageOut) => {
    const x = get(a), y = get(b);
    if (x === null && y === null) return byName(a, b);
    if (x === null) return 1; // missing last in both directions
    if (y === null) return -1;
    return x === y ? byName(a, b) : sign * (x - y);
  };
  const cmp: Record<SortKey, (a: PackageOut, b: PackageOut) => number> = {
    name: (a, b) => sign * byName(a, b),
    assets: num((p) => p.asset_count),
    scanned: num(ts),
    issues: num((p) => p.coverage.assets_with_dependency_errors),
    version: (a, b) => {
      if (!a.version && !b.version) return byName(a, b);
      if (!a.version) return 1;
      if (!b.version) return -1;
      const c = collator.compare(a.version, b.version);
      return c === 0 ? byName(a, b) : sign * c;
    },
  };
  return [...kept].sort(cmp[v.sort]);
}
