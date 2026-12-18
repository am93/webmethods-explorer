/** What the user put on the graph, kept apart per level so the Packages / Assets views can be switched. */
export type GraphView = "package" | "asset";

export interface GraphSeeds {
  /** Package names (package-level seeds). */
  packages: string[];
  /** Asset ids (entity-level seeds). */
  assets: string[];
  view: GraphView;
}

export const emptySeeds: GraphSeeds = { packages: [], assets: [], view: "package" };

const union = (a: string[], b: string[]) => Array.from(new Set([...a, ...b]));

/** `pkg:<name>` seeds go to the package list (and switch to the package view), anything else is an asset id. */
export function applyAddRequest(s: GraphSeeds, ids: string[]): GraphSeeds {
  const pk = ids.filter((i) => i.startsWith("pkg:")).map((i) => i.slice(4));
  const assets = ids.filter((i) => !i.startsWith("pkg:"));
  let next = s;
  if (pk.length) next = { ...next, packages: union(next.packages, pk), view: "package" };
  if (assets.length) next = { ...next, assets: union(next.assets, assets), view: "asset" };
  return next;
}

export function withPackages(s: GraphSeeds, names: string[]): GraphSeeds {
  const merged = union(s.packages, names);
  return merged.length === s.packages.length ? s : { ...s, packages: merged };
}

/** Seeds in the form `buildRequest` understands (all `pkg:` -> package level, plain ids -> entity level). */
export function selectionFor(s: GraphSeeds): string[] {
  return s.view === "package" ? s.packages.map((p) => `pkg:${p}`) : s.assets;
}
