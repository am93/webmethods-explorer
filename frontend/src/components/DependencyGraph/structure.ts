import type { GraphEdge, GraphNode, RelatedExpansion } from "../../api/graphTypes";

const base = (id: string, source: string, target: string, synthetic: "member" | "link"): GraphEdge => ({
  id, source, target, relationship_type: synthetic, confidence: "static", resolution_status: "resolved",
  discovery_methods: [], count: 1, has_error: false, synthetic,
});

/**
 * Edges the client adds so nothing floats on the graph:
 * - member: a package node -> every one of its entities that is shown ("this package, these are its entities");
 * - link: reference package <-> a related package whose entities were opened, because the aggregated package
 *   edge is hidden by the server while its entities are shown (outgoing: R -> Q, incoming: Q -> R).
 * Both kinds are layout inputs too, so a package sits next to its entities instead of off on its own.
 */
export function withStructuralEdges(nodes: GraphNode[], edges: GraphEdge[], related: RelatedExpansion[]): GraphEdge[] {
  const pkgId = new Map<string, string>();
  for (const n of nodes) if (n.kind === "package" && n.package) pkgId.set(n.package, n.id);
  const out = [...edges];
  for (const n of nodes) {
    if (n.kind === "package" || !n.package) continue;
    const p = pkgId.get(n.package);
    if (p) out.push(base(`member:${p}>${n.id}`, p, n.id, "member"));
  }
  const have = new Set(edges.map((e) => `${e.source}>${e.target}`));
  for (const r of related) {
    const a = pkgId.get(r.anchor);
    const q = pkgId.get(r.package);
    if (!a || !q || a === q) continue;
    const [source, target] = r.direction === "outgoing" ? [a, q] : [q, a];
    if (have.has(`${source}>${target}`)) continue;
    have.add(`${source}>${target}`);
    out.push(base(`link:${source}>${target}`, source, target, "link"));
  }
  return out;
}
