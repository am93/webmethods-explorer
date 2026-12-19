import type { Finding, FindingKind, ReleaseCheckOut } from "../../api/releaseTypes";

/** Kinds in display order (most severe first; same order as the backend's severities). */
export const KINDS: FindingKind[] = [
  "shared_entity",
  "depends_on_pool_entity",
  "used_by_pool_entity",
  "depends_on_pool_package",
  "used_by_pool_package",
  "shared_package",
];

export const KIND_LABEL: Record<FindingKind, string> = {
  shared_entity: "Same entity changed in both",
  depends_on_pool_entity: "New ticket uses a pool entity",
  used_by_pool_entity: "Pool entity uses the new ticket",
  depends_on_pool_package: "New ticket uses a pool package",
  used_by_pool_package: "Pool package uses the new ticket",
  shared_package: "Same package only",
};

export const KIND_HINT: Record<FindingKind, string> = {
  shared_entity: "The same entity carries the new ticket and a pool ticket: both changed it.",
  depends_on_pool_entity: "An entity of the new ticket depends on an entity that carries a pool ticket.",
  used_by_pool_entity: "An entity that carries a pool ticket depends on an entity of the new ticket.",
  depends_on_pool_package: "An entity of the new ticket depends on an entity of a pool package (without a pool ticket).",
  used_by_pool_package: "An entity of a pool package (without a pool ticket) depends on an entity of the new ticket.",
  shared_package: "The new ticket changed entities in a pool package; no direct dependency.",
};

/** Does the finding involve this package (the new ticket's side or the other side)? */
export const involves = (f: Finding, pkg: string) => f.package === pkg || f.other?.package === pkg;

const cmp = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").localeCompare(b ?? "");

export interface FindingGroup {
  kind: FindingKind;
  findings: Finding[];
}

/** Findings grouped by kind in severity order (empty groups dropped); rows sorted by package, entity, other. */
export function groupFindings(findings: Finding[], pkg: string | null = null): FindingGroup[] {
  const shown = pkg ? findings.filter((f) => involves(f, pkg)) : findings;
  return KINDS.map((kind) => ({
    kind,
    findings: shown
      .filter((f) => f.kind === kind)
      .sort((a, b) =>
        cmp(a.package, b.package) || cmp(a.entity.qualified_name, b.entity.qualified_name)
        || cmp(a.other?.package, b.other?.package) || cmp(a.other?.qualified_name, b.other?.qualified_name)),
  })).filter((g) => g.findings.length > 0);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Distinct pool packages of the result (the graph lists every pool package). */
export const poolPackageCount = (r: ReleaseCheckOut) => r.graph.nodes.filter((n) => n.role === "pool").length;

/** e.g. "3 conflicts: 1 shared entity, 2 dependencies; 2 of 7 pool packages affected". */
export function summaryText(r: ReleaseCheckOut): string {
  const s = r.summary;
  const deps = s.depends_on_pool_entity + s.used_by_pool_entity + s.depends_on_pool_package + s.used_by_pool_package;
  const parts = [
    s.shared_entity ? plural(s.shared_entity, "shared entity", "shared entities") : "",
    deps ? plural(deps, "dependency", "dependencies") : "",
    s.shared_package ? plural(s.shared_package, "same-package entity", "same-package entities") : "",
  ].filter(Boolean);
  return `${plural(s.total, "conflict", "conflicts")}: ${parts.join(", ")}; `
    + `${s.conflicting_pool_packages} of ${poolPackageCount(r)} pool packages affected`;
}
