import type { Finding, FindingKind, PoolOut, ReleaseCheckOut } from "../../api/releaseTypes";

/** Fixtures for the release-check tests. */

export const poolOut = (tickets: [string, number, number][]): PoolOut => ({
  tickets: tickets.map(([ticket, asset_count, package_count]) => ({ ticket, asset_count, package_count })),
  total: tickets.length,
  max_tickets: 200,
});

export function finding(kind: FindingKind, pkg: string, qn: string, other: [string, string | null] | null, pool: string[] = ["XYZ-1"]): Finding {
  const severity = { shared_entity: 1, depends_on_pool_entity: 2, used_by_pool_entity: 2, depends_on_pool_package: 3, used_by_pool_package: 3, shared_package: 4 }[kind];
  return {
    kind, severity, package: pkg,
    entity: { id: `${pkg}/${qn}`, qualified_name: qn, type: "flow", package: pkg, tickets: ["NEW-1"] },
    other: other ? { id: other[1] ? `${other[0]}/${other[1]}` : null, qualified_name: other[1], package: other[0], tickets: pool } : null,
    pool_tickets: pool,
    relationship_type: kind.startsWith("shared") ? null : "references",
    direction: kind.startsWith("depends") ? "uses" : kind.startsWith("used_by") ? "used_by" : null,
  };
}

export function result(findings: Finding[], extra: Partial<ReleaseCheckOut> = {}): ReleaseCheckOut {
  const count = (k: FindingKind) => findings.filter((f) => f.kind === k).length;
  const pkgs = [...new Set(findings.flatMap((f) => [f.package, f.other?.package ?? f.package]))];
  return {
    ticket: "NEW-1",
    pool: ["XYZ-1", "XYZ-2"],
    summary: {
      shared_entity: count("shared_entity"), depends_on_pool_entity: count("depends_on_pool_entity"), used_by_pool_entity: count("used_by_pool_entity"),
      depends_on_pool_package: count("depends_on_pool_package"), used_by_pool_package: count("used_by_pool_package"), shared_package: count("shared_package"),
      total: findings.length, conflicting_pool_packages: pkgs.length, new_ticket_entities: 2, new_ticket_packages: 1,
    },
    findings,
    graph: {
      nodes: [...pkgs, "Idle1", "Idle2"].map((p) => ({ id: `pkg:${p}`, package: p, role: "pool", state: "match", pool_tickets: ["XYZ-1"], new_entity_count: 0, finding_count: 1 })),
      edges: [],
    },
    warnings: [],
    truncated: false,
    ...extra,
  };
}
