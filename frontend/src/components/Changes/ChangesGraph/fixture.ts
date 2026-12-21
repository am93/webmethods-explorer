import type { ChangeEntityOut, ChangePackageOut, ChangesOut, EntityEdgeOut } from "../../../api/gitTypes";

/** Tests and `?mockGit=big`: a synthetic change graph of `packages` x `perPackage` modified entities and the given entity edges. */
export function syntheticChanges(packages: number, perPackage: number, edges: [string, string][] = []): ChangesOut {
  const pkgName = (p: number) => `Pkg${String(p).padStart(3, "0")}`;
  const entities: ChangeEntityOut[] = [];
  const pkgs: ChangePackageOut[] = [];
  for (let p = 0; p < packages; p++) {
    const name = pkgName(p);
    const ids: string[] = [];
    for (let e = 0; e < perPackage; e++) {
      const qn = `ns${p}:svc${String(e).padStart(4, "0")}`;
      const id = `ent:${name}/${qn}`;
      ids.push(id);
      entities.push({
        id, asset_id: `${name}/${qn}`, asset_ids: [`${name}/${qn}`], package: name, qualified_name: qn, name: qn.split(":")[1],
        type: "flow", state: "modified", renamed_from: null, in_scan: true, removed_in_scan: false, ghost: false, from_java: false,
        file_count: 1, paths: [],
      });
    }
    pkgs.push({
      id: `pkg:${name}`, name, changed: true, state: "modified", package_level_change: false, change_count: perPackage,
      entity_count: perPackage, package_level_files: 0, paths: [], renamed_away: [], in_scan: true, removed_in_scan: false, entities: ids,
    });
  }
  const entity_edges: EntityEdgeOut[] = edges.map(([source, target]) => ({
    id: `${source}->${target}`, source, target, relationship_types: ["invokes"], count: 1,
  }));
  return {
    range: { kind: "commit", from_sha: null, to_sha: "f".repeat(40), base_sha: null, linear: true },
    complete: true, truncated: false, packages: pkgs, entities, entity_edges, package_edges: [], ghosts: [],
    outside: { count: 0, sample: [] }, ignored_count: 0,
    totals: { packages, entities: entities.length, entities_returned: entities.length, files: entities.length },
    last_scan: { id: "s", kind: "full", status: "succeeded", ended_at: "2026-12-18T10:00:00+00:00" }, warnings: [],
    limits: { max_entities: 2000, max_entity_edges: 10000, max_paths: 20, max_outside_sample: 50, max_changed_files: 20000 },
  };
}

/** Pseudo-random edges between the entities of `c` (deterministic). */
export function randomEdges(c: ChangesOut, n: number): [string, string][] {
  let s = 1;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const ids = c.entities.map((e) => e.id);
  const out = new Map<string, [string, string]>();
  for (let i = 0; i < n; i++) {
    const a = ids[Math.floor(r() * ids.length)];
    const b = ids[Math.floor(r() * ids.length)];
    if (a !== b) out.set(`${a}->${b}`, [a, b]);
  }
  return [...out.values()];
}
