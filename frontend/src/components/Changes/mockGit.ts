import { ApiError } from "../../api/http";
import type {
  ChangeEntityOut, ChangePackageOut, ChangesOut, CommitOut, CommitPageOut, EntityEdgeOut, EntityState, GitApi, GitStatusOut,
  GitWarning, PackageEdgeOut, ScanRef,
} from "../../api/gitTypes";
import { syntheticChanges } from "./ChangesGraph/fixture";

/**
 * `?mockGit=1`: a canned repository for the Changes view. Entity asset ids are those of `?mockInventory=1`
 * (PackageTree/mockInventory.ts), so the details panel works when both are set. `?mockGit=norepo` answers a folder
 * that is not a git repository, `?mockGit=noscan` a repository without a scan, `?mockGit=big` 2000 changed entities.
 *
 * History (newest first, topological): a merge of a side line (s1, s2) into the main line (c5 <- docs <- c4), a commit
 * that does not touch the scanned folder (docs), and enough old commits to need a second page at a small `limit`.
 */

const mode = () => new URLSearchParams(window.location.search).get("mockGit");
const sha = (n: number) => n.toString(16).padStart(8, "0").repeat(5);
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-18T16:00:00+01:00");

interface MockCommit { sha: string; subject: string; body: string; author: string; parents: string[]; touches: boolean }

/** Ids by name, so the change sets below read as a story. */
const S = { merge: sha(9), c5: sha(8), s2: sha(7), s1: sha(6), docs: sha(5), c4: sha(4), c3: sha(3), c2: sha(2), c1: sha(1) };
const OLD = Array.from({ length: 24 }, (_, i) => sha(0x100 + i)); // older linear history, newest first

const COMMITS: MockCommit[] = [
  { sha: S.merge, subject: "Merge branch 'feature/notify' into develop", body: "", author: "Jana Novak", parents: [S.c5, S.s2], touches: true },
  { sha: S.c5, subject: "XYZ-1234 Validate order lines before insert", body: "Rejects empty lines early.", author: "John Doe", parents: [S.docs], touches: true },
  { sha: S.s2, subject: "XYZ-2100 Send the mail through the new notify package", body: "", author: "Jana Novak", parents: [S.s1], touches: true },
  { sha: S.s1, subject: "XYZ-2100 Add NotifyPkg", body: "First version of the mail service.", author: "Jana Novak", parents: [S.c4], touches: true },
  { sha: S.docs, subject: "Update the README", body: "", author: "John Doe", parents: [S.c4], touches: false },
  { sha: S.c4, subject: "XYZ-2000 Move formatDate to OrderPkg as fmtDate", body: "", author: "John Doe", parents: [S.c3], touches: true },
  { sha: S.c3, subject: "XYZ-2000 Remove legacySubmit", body: "It was deprecated for two releases.", author: "John Doe", parents: [S.c2], touches: true },
  { sha: S.c2, subject: "XYZ-2000 Write the order through the DB adapter", body: "", author: "Jana Novak", parents: [S.c1], touches: true },
  { sha: S.c1, subject: "Log cancellations", body: "", author: "John Doe", parents: [OLD[0]], touches: true },
  ...OLD.map((s, i) => ({
    sha: s, subject: `Older change ${OLD.length - i}`, body: "", author: i % 2 ? "John Doe" : "Jana Novak",
    parents: i + 1 < OLD.length ? [OLD[i + 1]] : [], touches: i % 3 !== 1,
  })),
];

const commitOut = (c: MockCommit, i: number): CommitOut => ({
  sha: c.sha, short: c.sha.slice(0, 7), subject: c.subject, body_first_line: c.body, author: c.author,
  date: new Date(T0 - i * DAY / 2).toISOString().replace("Z", "+00:00"), parents: c.parents, is_merge: c.parents.length > 1,
  touches_folder: c.touches, shallow: false,
});

// ---- change sets per commit --------------------------------------------------------------------------------

interface EntChange { pkg: string; qn: string; type: string | null; state: EntityState; inScan: boolean; renamedFrom?: [string, string] }
interface PkgFiles { pkg: string; paths: string[]; state?: "added" | "deleted" }

const e = (pkg: string, qn: string, type: string | null, state: EntityState, inScan = true, renamedFrom?: [string, string]): EntChange =>
  ({ pkg, qn, type, state, inScan, renamedFrom });

const CHANGES: Record<string, { ents: EntChange[]; pkgFiles?: PkgFiles[]; outside?: string[] }> = {
  // The merge against its first parent (c5) = the side line's net change.
  [S.merge]: {
    ents: [e("NotifyPkg", "notify.mail:sendMail", null, "added", false), e("CommonPkg", "common.util:logEvent", "flow", "modified")],
    pkgFiles: [{ pkg: "NotifyPkg", paths: ["NotifyPkg/manifest.v3"], state: "added" }],
  },
  [S.c5]: { ents: [e("OrderPkg", "orders.api:createOrder", "flow", "modified"), e("DbAdapterPkg", "db.services:insertOrder", "adapter_service", "modified")] },
  [S.s2]: { ents: [e("NotifyPkg", "notify.mail:sendMail", null, "modified", false), e("CommonPkg", "common.util:logEvent", "flow", "modified")] },
  [S.s1]: {
    ents: [e("NotifyPkg", "notify.mail:sendMail", null, "added", false)],
    pkgFiles: [{ pkg: "NotifyPkg", paths: ["NotifyPkg/manifest.v3"], state: "added" }],
  },
  [S.docs]: { ents: [], outside: ["README.md"] },
  [S.c4]: { ents: [e("OrderPkg", "orders.util:fmtDate", null, "renamed", false, ["CommonPkg", "common.util:formatDate"])] },
  [S.c3]: { ents: [e("OrderPkg", "orders.api:legacySubmit", "flow", "deleted")], pkgFiles: [{ pkg: "OrderPkg", paths: ["OrderPkg/manifest.v3"] }] },
  [S.c2]: { ents: [e("OrderPkg", "orders.api:createOrder", "flow", "modified"), e("DbAdapterPkg", "db.services:insertOrder", "adapter_service", "added")] },
  [S.c1]: { ents: [e("OrderPkg", "orders.api:cancelOrder", "flow", "modified"), e("CommonPkg", "common.util:logEvent", "flow", "modified")] },
};
const OLD_CHANGE: EntChange[] = [e("OrderPkg", "orders.docs:Order", "document", "modified"), e("CommonPkg", "common.docs:Envelope", "document", "modified")];
const changeOf = (s: string) => CHANGES[s] ?? { ents: [OLD_CHANGE[parseInt(s.slice(0, 8), 16) % 2]] };

/** Dependencies of the last scan between mock assets (asset ids of mockInventory). */
const DEPS: [string, string, string][] = [
  ["OrderPkg/orders.api:createOrder", "DbAdapterPkg/db.services:insertOrder", "references"],
  ["OrderPkg/orders.api:createOrder", "CommonPkg/common.util:logEvent", "invokes"],
  ["OrderPkg/orders.api:cancelOrder", "OrderPkg/orders.api:createOrder", "invokes"],
  ["OrderPkg/orders.api:cancelOrder", "CommonPkg/common.util:logEvent", "invokes"],
  ["OrderPkg/orders.api:legacySubmit", "OrderPkg/orders.api:createOrder", "invokes"],
  ["OrderPkg/orders.docs:Order", "CommonPkg/common.docs:Envelope", "references"],
];

const LAST_SCAN: ScanRef = { id: "scan-mock-1", kind: "full", status: "succeeded", ended_at: "2026-12-18T10:00:00+00:00" };
const LIMITS = { max_entities: 2000, max_entity_edges: 10000, max_paths: 20, max_outside_sample: 50, max_changed_files: 20000 };
const STALE: GitWarning = { code: "scan_may_be_stale", message: "No full or incremental scan has finished since the newest commit: dependencies may be out of date. Run one to refresh them." };

const notFound = (rev: string) => new ApiError(422, `Unknown revision: ${rev}`);
function indexOf(rev: string): number {
  const r = rev === "HEAD" ? S.merge : rev.toLowerCase();
  const hits = COMMITS.flatMap((c, i) => (c.sha.startsWith(r) ? [i] : []));
  if (hits.length !== 1) throw notFound(rev);
  return hits[0];
}

/** Ancestors of a commit (itself included). */
function ancestors(s: string): Set<string> {
  const seen = new Set<string>();
  const todo = [s];
  while (todo.length) {
    const x = todo.pop()!;
    if (seen.has(x)) continue;
    seen.add(x);
    todo.push(...(COMMITS.find((c) => c.sha === x)?.parents ?? []));
  }
  return seen;
}

function buildChanges(from: string | undefined, to: string): ChangesOut {
  const ti = indexOf(to);
  const fi = from ? indexOf(from) : ti;
  const [newer, older] = fi < ti ? [fi, ti] : [ti, fi]; // smaller index = newer
  const newerSha = COMMITS[newer].sha;
  const olderSha = COMMITS[older].sha;
  const linear = ancestors(newerSha).has(olderSha);
  // Commits of the range: ancestors of the newer end that are not ancestors of the older end's parents.
  const base = new Set<string>(COMMITS[older].parents.flatMap((p) => [...ancestors(p)]));
  const inRange = COMMITS.filter((c, i) => i >= newer && i <= older && ancestors(newerSha).has(c.sha) && !base.has(c.sha));
  const range = from && from !== to ? inRange : [COMMITS[ti]];

  // Oldest first, so the newest state of an entity wins (added then modified stays added).
  const ents = new Map<string, EntChange>();
  const pkgFiles = new Map<string, PkgFiles>();
  const outside: string[] = [];
  for (const c of [...range].reverse()) {
    const ch = changeOf(c.sha);
    for (const x of ch.ents) {
      const key = `${x.pkg}/${x.qn}`;
      const prev = ents.get(key);
      ents.set(key, prev?.state === "added" && x.state === "modified" ? prev : x);
    }
    for (const p of ch.pkgFiles ?? []) {
      const prev = pkgFiles.get(p.pkg);
      pkgFiles.set(p.pkg, { pkg: p.pkg, paths: [...new Set([...(prev?.paths ?? []), ...p.paths])], state: prev?.state ?? p.state });
    }
    outside.push(...(ch.outside ?? []));
  }

  const entities: ChangeEntityOut[] = [...ents.values()]
    .map((x) => {
      const assetId = x.inScan ? `${x.pkg}/${x.qn}` : null;
      const name = x.qn.split(":").pop() ?? x.qn;
      return {
        id: `ent:${x.pkg}/${x.qn}`, asset_id: x.state === "deleted" ? null : assetId, asset_ids: assetId ? [assetId] : [],
        package: x.pkg, qualified_name: x.qn, name, type: x.type, state: x.state,
        renamed_from: x.renamedFrom ? { package: x.renamedFrom[0], qualified_name: x.renamedFrom[1] } : null,
        in_scan: x.inScan, removed_in_scan: false, ghost: !x.inScan || x.state === "deleted", from_java: x.type === "java_service",
        file_count: 2, paths: [`${x.pkg}/ns/${x.qn.replace(/[.:]/g, "/")}/node.ndf`, `${x.pkg}/ns/${x.qn.replace(/[.:]/g, "/")}/flow.xml`],
      };
    })
    .sort((a, b) => a.package.localeCompare(b.package) || a.qualified_name.localeCompare(b.qualified_name));

  const renamedAway = new Map<string, string[]>();
  for (const x of entities) {
    if (x.renamed_from) renamedAway.set(x.renamed_from.package, [...(renamedAway.get(x.renamed_from.package) ?? []), x.renamed_from.qualified_name]);
  }
  const names = [...new Set([...entities.map((x) => x.package), ...pkgFiles.keys(), ...renamedAway.keys()])].sort();
  const packages: ChangePackageOut[] = names.map((name) => {
    const own = entities.filter((x) => x.package === name);
    const files = pkgFiles.get(name);
    const away = renamedAway.get(name) ?? [];
    const inScan = name !== "NotifyPkg";
    return {
      id: `pkg:${name}`, name, changed: true, state: files?.state ?? "modified", package_level_change: !!files,
      change_count: own.length + (files?.paths.length ?? 0) + away.length, entity_count: own.length,
      package_level_files: files?.paths.length ?? 0, paths: files?.paths ?? [], renamed_away: away,
      in_scan: inScan, removed_in_scan: false, entities: own.map((x) => x.id),
    };
  });

  const alive = new Map(entities.filter((x) => x.asset_id).map((x) => [x.asset_id!, x]));
  const entity_edges: EntityEdgeOut[] = DEPS.flatMap(([s, t, rel]) => {
    const a = alive.get(s);
    const b = alive.get(t);
    return a && b ? [{ id: `${a.id}->${b.id}`, source: a.id, target: b.id, relationship_types: [rel], count: 1 }] : [];
  }).sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
  const pkgEdges = new Map<string, PackageEdgeOut>();
  for (const ed of entity_edges) {
    const src = `pkg:${ed.source.slice(4).split("/")[0]}`;
    const tp = `pkg:${ed.target.slice(4).split("/")[0]}`;
    if (src === tp) continue;
    const id = `${src}->${tp}`;
    const prev = pkgEdges.get(id);
    pkgEdges.set(id, {
      id, source: src, target: tp, count: (prev?.count ?? 0) + 1,
      relationship_types: [...new Set([...(prev?.relationship_types ?? []), ...ed.relationship_types])].sort(),
    });
  }

  const warnings: GitWarning[] = [STALE];
  if (!linear) warnings.push({ code: "range_not_linear", message: "The older commit is not an ancestor of the newer one (parallel lines of a merge)." });
  const ghosts = entities.filter((x) => x.ghost).map((x) => x.id);
  return {
    range: {
      kind: range.length > 1 || (from && from !== to) ? "range" : "commit",
      from_sha: from && from !== to ? olderSha : null, to_sha: from && from !== to ? newerSha : COMMITS[ti].sha,
      base_sha: (from && from !== to ? COMMITS[older] : COMMITS[ti]).parents[0] ?? null, linear,
    },
    complete: true, truncated: false, packages, entities, entity_edges,
    package_edges: [...pkgEdges.values()].sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target)),
    ghosts, outside: { count: outside.length, sample: outside.slice(0, LIMITS.max_outside_sample) }, ignored_count: 0,
    totals: {
      packages: packages.length, entities: entities.length, entities_returned: entities.length,
      files: entities.reduce((n, x) => n + x.file_count, 0) + packages.reduce((n, p) => n + p.package_level_files, 0) + outside.length,
    },
    last_scan: LAST_SCAN, warnings, limits: LIMITS,
  };
}

const delay = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 50));

/**
 * `?mockGit=big`: every selection changed 2000 entities (the backend's cap) in 40 packages, each package a chain of
 * dependencies plus 60 between packages: for checking that large graphs stay responsive.
 */
function bigChanges(): ChangesOut {
  const base = syntheticChanges(40, 50);
  const edges: [string, string][] = [];
  for (const p of base.packages) for (let i = 1; i < p.entities.length; i++) edges.push([p.entities[i - 1], p.entities[i]]);
  for (let i = 0; i < 60; i++) edges.push([base.packages[i % 40].entities[i % 50], base.packages[(i * 7 + 3) % 40].entities[(i * 3) % 50]]);
  return { ...syntheticChanges(40, 50, edges.filter(([a, b]) => a !== b)), warnings: [STALE] };
}

export const mockGitApi: GitApi = {
  async status() {
    const m = mode();
    if (m === "norepo") {
      return delay<GitStatusOut>({
        is_repo: false, error: "not_a_repo", message: "The scanned folder is not inside a git repository.", prefix: "", head: null,
        branch: null, detached: false, shallow: false, partial: false, single_package: null, last_scan: LAST_SCAN,
        warnings: [{ code: "not_a_repo", message: "The scanned folder is not inside a git repository." }],
      });
    }
    return delay<GitStatusOut>({
      is_repo: true, error: null, message: null, prefix: "packages", head: S.merge, branch: "develop", detached: false,
      shallow: false, partial: false, single_package: null, last_scan: m === "noscan" ? null : LAST_SCAN,
      warnings: m === "noscan" ? [{ code: "no_scan", message: "This instance has no scan yet." }] : [STALE],
    });
  },
  async commits(_iid, q = {}) {
    if (mode() === "norepo") throw new ApiError(409, "Not a git repository");
    const text = q.q?.trim().toLowerCase();
    const author = q.author?.trim().toLowerCase();
    const all = COMMITS.map(commitOut).filter((c) =>
      (!text || c.subject.toLowerCase().includes(text) || c.sha.startsWith(text)) && (!author || c.author.toLowerCase().includes(author)));
    let start = q.offset ?? 0;
    if (q.after) {
      const i = all.findIndex((c) => c.sha === q.after);
      if (i < 0) throw notFound(q.after);
      start = i + 1;
    }
    const limit = q.limit ?? 200;
    const items = all.slice(start, start + limit);
    return delay<CommitPageOut>({
      items, total: all.length, offset: start, limit, has_more: start + limit < all.length, truncated: false, warnings: [],
    });
  },
  async changes(_iid, q) {
    if (mode() === "norepo") throw new ApiError(409, "Not a git repository");
    const out = buildChanges(q.from, q.to);
    if (mode() === "big") return delay(bigChanges());
    if (mode() === "noscan") {
      return delay<ChangesOut>({
        ...out, last_scan: null, entity_edges: [], package_edges: [],
        entities: out.entities.map((x) => ({ ...x, type: null, asset_id: null, asset_ids: [], in_scan: false, ghost: true })),
        ghosts: out.entities.map((x) => x.id), warnings: [{ code: "no_scan", message: "This instance has no scan yet." }],
      });
    }
    return delay(out);
  },
};

/** Named shas of the mock history (tests). */
export const MOCK_SHAS = S;
