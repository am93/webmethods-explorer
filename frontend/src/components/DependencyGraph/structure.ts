import type { GraphEdge, GraphNode, RelatedExpansion } from "../../api/graphTypes";

const base = (id: string, source: string, target: string, synthetic: "member" | "link"): GraphEdge => ({
  id, source, target, relationship_type: synthetic, confidence: "static", resolution_status: "resolved",
  discovery_methods: [], count: 1, has_error: false, synthetic,
});

/**
 * Edges the client adds so nothing floats on the graph:
 * - member: a package node -> every one of its entities that is shown ("this package, these are its entities");
 * - link: entity <-> the package it relates to, in the real direction of the dependency (the entity uses the
 *   package: entity -> package; the package uses the entity: package -> entity). So the chain reads
 *   package -> entity -> reference. A package whose entities are not shown is linked to the reference directly
 *   instead (outgoing: R -> Q, incoming: Q -> R), because the server hides that aggregated edge while the
 *   entities are open.
 * All of them are layout inputs too, so a package sits next to its entities instead of off on its own.
 */
export function withStructuralEdges(nodes: GraphNode[], edges: GraphEdge[], related: RelatedExpansion[]): GraphEdge[] {
  const pkgId = new Map<string, string>();
  for (const n of nodes) if (n.kind === "package" && n.package) pkgId.set(n.package, n.id);
  const out = [...edges];
  const have = new Set(edges.map((e) => `${e.source}>${e.target}`));
  const add = (source: string, target: string, kind: "member" | "link") => {
    const key = `${source}>${target}`;
    if (have.has(key)) return;
    have.add(key);
    out.push(base(`${kind}:${key}`, source, target, kind));
  };
  const withChildren = new Set<string>();
  for (const n of nodes) {
    if (n.kind === "package" || !n.package) continue;
    const p = pkgId.get(n.package);
    if (!p) continue;
    withChildren.add(n.package);
    add(p, n.id, "member");
    for (const ref of n.related ?? []) {
      const other = pkgId.get(ref.package);
      if (!other || other === p) continue;
      if (ref.direction === "uses") add(n.id, other, "link");
      else add(other, n.id, "link");
    }
  }
  for (const r of related) {
    if (withChildren.has(r.package)) continue; // its entities carry the connection
    const a = pkgId.get(r.anchor);
    const q = pkgId.get(r.package);
    if (!a || !q || a === q) continue;
    if (r.direction === "outgoing") add(a, q, "link");
    else add(q, a, "link");
  }
  return out;
}
