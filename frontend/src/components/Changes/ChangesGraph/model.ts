import type { ChangeEntityOut, ChangePackageOut, ChangesOut, EntityState, GitStatusOut, GitWarning, PackageState } from "../../../api/gitTypes";

/** Pure model of the change graph: which nodes are visible and which edges connect them. */

/** "package": packages collapsed unless the user opens them; "entity": every package open (entities grouped). */
export type GraphMode = "package" | "entity";

export interface ChangeNodeSpec {
  /** "pkg:<name>" or the entity id "ent:<package>/<qualified_name>". */
  id: string;
  kind: "package" | "entity";
  /** Package node with its entities shown inside it. */
  expanded: boolean;
  /** Id of the package node that contains an entity (null for packages). */
  parent: string | null;
  pkg: ChangePackageOut;
  entity: ChangeEntityOut | null;
}

export interface ChangeEdgeSpec {
  /** "<source>-><target>" (same form as the response's edge ids). */
  id: string;
  source: string;
  target: string;
  /** Entity dependencies (pairs of changed entities) behind the edge. */
  pairs: number;
  /** Dependency rows behind the edge. */
  rows: number;
  relationship_types: string[];
  /** Both ends are entities: the label counts rows; otherwise it counts entity pairs. */
  entityLevel: boolean;
}

export interface ChangeModel {
  nodes: ChangeNodeSpec[];
  edges: ChangeEdgeSpec[];
}

/** Packages that can open: those with returned entities. */
export const canExpand = (p: ChangePackageOut) => p.entities.length > 0;

/** Is the package shown open in this mode? */
export const isOpen = (p: ChangePackageOut, mode: GraphMode, expanded: ReadonlySet<string>) =>
  canExpand(p) && (mode === "entity" || expanded.has(p.name));

/**
 * Visible nodes (each open package followed by its entities) and the edges between them. Every edge comes from
 * `entity_edges` only: each end goes to its visible node (the entity when its package is open, else the package),
 * edges are merged per visible pair (pairs and rows added, relationship types joined) and self-loops are dropped.
 * With every package closed this equals the response's `package_edges`.
 */
export function buildModel(changes: ChangesOut, mode: GraphMode, expanded: ReadonlySet<string>): ChangeModel {
  const entById = new Map(changes.entities.map((e) => [e.id, e]));
  const nodes: ChangeNodeSpec[] = [];
  const visible = new Map<string, string>(); // entity id -> visible node id
  for (const p of changes.packages) {
    const open = isOpen(p, mode, expanded);
    nodes.push({ id: p.id, kind: "package", expanded: open, parent: null, pkg: p, entity: null });
    for (const eid of p.entities) {
      const e = entById.get(eid);
      if (!e) continue;
      visible.set(eid, open ? eid : p.id);
      if (open) nodes.push({ id: eid, kind: "entity", expanded: false, parent: p.id, pkg: p, entity: e });
    }
  }
  const out = new Map<string, ChangeEdgeSpec>();
  for (const e of changes.entity_edges) {
    const source = visible.get(e.source);
    const target = visible.get(e.target);
    if (!source || !target || source === target) continue;
    const id = `${source}->${target}`;
    const prev = out.get(id);
    out.set(id, prev
      ? {
        ...prev, pairs: prev.pairs + 1, rows: prev.rows + e.count,
        relationship_types: [...new Set([...prev.relationship_types, ...e.relationship_types])].sort(),
      }
      : {
        id, source, target, pairs: 1, rows: e.count, relationship_types: [...e.relationship_types].sort(),
        entityLevel: source.startsWith("ent:") && target.startsWith("ent:"),
      });
  }
  return { nodes, edges: [...out.values()] };
}

/** Number shown on an edge. */
export const edgeCount = (e: ChangeEdgeSpec) => (e.entityLevel ? e.rows : e.pairs);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Short display name of a node id. */
export function nodeName(id: string): string {
  if (id.startsWith("pkg:")) return id.slice(4);
  const rest = id.replace(/^ent:/, "");
  const slash = rest.indexOf("/");
  return slash >= 0 ? rest.slice(slash + 1) : rest;
}

/** Tooltip / accessible name of an edge, e.g. "OrderPkg uses CommonPkg (invokes): 2 entity dependencies". */
export function edgeTitle(e: ChangeEdgeSpec): string {
  const what = e.entityLevel ? plural(e.rows, "dependency", "dependencies") : plural(e.pairs, "entity dependency", "entity dependencies");
  const types = e.relationship_types.length ? ` (${e.relationship_types.join(", ")})` : "";
  return `${nodeName(e.source)} uses ${nodeName(e.target)}${types}: ${what}`;
}

export const PACKAGE_STATE_LABEL: Record<PackageState, string> = { added: "Added", modified: "Modified", deleted: "Deleted" };
export const ENTITY_STATE_LABEL: Record<EntityState, string> = { added: "Added", modified: "Modified", deleted: "Deleted", renamed: "Renamed" };

/** Second row of a closed package, e.g. "Modified · 2 entities · 1 package file". */
export function packageSummary(p: ChangePackageOut): string {
  const parts = [PACKAGE_STATE_LABEL[p.state]];
  if (p.entity_count || (!p.package_level_files && !p.renamed_away.length)) parts.push(`${p.entity_count} ${p.entity_count === 1 ? "entity" : "entities"}`);
  if (p.package_level_files) parts.push(`${p.package_level_files} package ${p.package_level_files === 1 ? "file" : "files"}`);
  if (p.renamed_away.length) parts.push(`${p.renamed_away.length} renamed away`);
  if (!p.in_scan) parts.push("not scanned");
  return parts.join(" · ");
}

/** Accessible name of a package node / list row. */
export function packageLabel(p: ChangePackageOut, open?: boolean): string {
  const parts = [`Package ${p.name}`, PACKAGE_STATE_LABEL[p.state].toLowerCase(), plural(p.change_count, "change", "changes")];
  if (p.package_level_files) parts.push(plural(p.package_level_files, "package-level file", "package-level files"));
  if (p.renamed_away.length) parts.push(`${p.renamed_away.length} renamed away`);
  if (!p.in_scan) parts.push("not in the last scan");
  if (open !== undefined && canExpand(p)) parts.push(open ? "expanded" : "collapsed");
  return parts.join(", ");
}

/** Why an entity is a ghost (null = it is not). */
export function ghostReason(e: ChangeEntityOut): string | null {
  if (!e.ghost) return null;
  if (e.state === "deleted") return "deleted in this selection";
  return "not in the last scan";
}

/** Accessible name of an entity node / list row. */
export function entityLabel(e: ChangeEntityOut): string {
  const parts = [`Entity ${e.qualified_name} in ${e.package}`, ENTITY_STATE_LABEL[e.state].toLowerCase()];
  if (e.renamed_from) parts.push(`renamed from ${e.renamed_from.package} ${e.renamed_from.qualified_name}`);
  const ghost = ghostReason(e);
  if (ghost && e.state !== "deleted") parts.push(ghost);
  return parts.join(", ");
}

/**
 * Warnings to show for a result: the response's, then those of the repository status (shallow clone, truncated
 * history) not already there; one per code.
 */
export function mergedWarnings(changes: ChangesOut, status: GitStatusOut | undefined): GitWarning[] {
  const seen = new Set<string>();
  const out: GitWarning[] = [];
  for (const w of [...changes.warnings, ...(status?.warnings ?? [])]) {
    if (seen.has(w.code)) continue;
    seen.add(w.code);
    out.push(w);
  }
  return out;
}

/** "Commit 1a2b3c4" or "Commits 1a2b3c4..5d6e7f8" of a response. */
export function rangeText(changes: ChangesOut): string {
  const r = changes.range;
  const s = (x: string) => x.slice(0, 7);
  if (r.kind === "range" && r.from_sha) return `Commits ${s(r.from_sha)} to ${s(r.to_sha)} (both included)`;
  return `Commit ${s(r.to_sha)}`;
}
