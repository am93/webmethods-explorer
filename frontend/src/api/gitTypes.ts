/** "Changes" view (git) types - field for field the pydantic models of backend/app/api/git_schemas.py. */

/** Codes: shallow, partial, no_commits, head_unreadable, folder_not_in_head, history_truncated, missing_objects,
 * shallow_boundary, too_many_changes, too_many_entities, too_many_edges, range_not_linear, no_scan, scan_may_be_stale, and on status
 * also not_a_repo, unsupported_repo, not_folder_instance. */
export interface GitWarning {
  code: string;
  message: string;
}

export interface ScanRef {
  id: string;
  kind: string;
  status: string;
  /** ISO datetime. */
  ended_at: string;
}

export type GitStatusError = "not_folder_instance" | "not_a_repo" | "unsupported_repo";

export interface GitStatusOut {
  is_repo: boolean;
  /** Set when `is_repo` is false. */
  error: GitStatusError | null;
  message: string | null;
  /** Scanned folder relative to the repository root, POSIX ("" = the root). */
  prefix: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  shallow: boolean;
  partial: boolean;
  /** Package name when the scanned folder itself is one package. */
  single_package: string | null;
  last_scan: ScanRef | null;
  warnings: GitWarning[];
}

export interface CommitOut {
  sha: string;
  short: string;
  subject: string;
  body_first_line: string;
  author: string;
  /** Author date, ISO 8601 with offset ("" for a broken commit). */
  date: string;
  /** First parent first. Complete only in the unfiltered list; may name commits not in the list (filter, paging,
   * shallow clone): lane code must tolerate unknown parents. */
  parents: string[];
  is_merge: boolean;
  /** false: the commit does not touch the scanned folder (the UI may dim it); null: unknown. */
  touches_folder: boolean | null;
  /** Shallow boundary. */
  shallow: boolean;
}

/** Newest committer date first, never a parent before its child; HEAD's whole history incl. merge side lines. */
export interface CommitPageOut {
  items: CommitOut[];
  total: number;
  offset: number;
  limit: number;
  has_more: boolean;
  truncated: boolean;
  warnings: GitWarning[];
}

export interface CommitQuery {
  limit?: number;
  offset?: number;
  /** Cursor: list the commits after this sha. */
  after?: string;
  q?: string;
  author?: string;
  /** ISO datetimes. */
  since?: string;
  until?: string;
}

/** `to` alone = that commit against its first parent; `from` + `to` = the range (either order, both ends included). */
export interface ChangesQuery {
  from?: string;
  to: string;
}

export type EntityState = "added" | "modified" | "deleted" | "renamed";
export type PackageState = "added" | "modified" | "deleted";

export interface RenamedFrom {
  package: string;
  qualified_name: string;
}

export interface ChangeEntityOut {
  /** "ent:<package>/<qualified_name>" */
  id: string;
  /** An alive asset of the last scan (for the details panel), else null. */
  asset_id: string | null;
  asset_ids: string[];
  package: string;
  qualified_name: string;
  name: string;
  type: string | null;
  state: EntityState;
  renamed_from: RenamedFrom | null;
  in_scan: boolean;
  removed_in_scan: boolean;
  /** Not in the last scan, or deleted in this selection. */
  ghost: boolean;
  from_java: boolean;
  file_count: number;
  /** At most `limits.max_paths`. */
  paths: string[];
}

export interface ChangePackageOut {
  /** "pkg:<name>" */
  id: string;
  name: string;
  changed: boolean;
  state: PackageState;
  /** Package-level files changed, or the package was added/deleted. */
  package_level_change: boolean;
  /** entity_count + package_level_files + renamed_away.length */
  change_count: number;
  /** All changed entities, also those cut by the entity cap. */
  entity_count: number;
  package_level_files: number;
  /** Package-level paths (at most `limits.max_paths`). */
  paths: string[];
  /** Qualified names of entities renamed into another package. */
  renamed_away: string[];
  in_scan: boolean;
  removed_in_scan: boolean;
  /** Ids of this package's returned entities. */
  entities: string[];
}

export interface EntityEdgeOut {
  /** "<src>-><tgt>" */
  id: string;
  source: string;
  target: string;
  relationship_types: string[];
  /** Dependency rows. */
  count: number;
}

export interface PackageEdgeOut {
  /** "pkg:A->pkg:B" */
  id: string;
  source: string;
  target: string;
  /** Entity pairs aggregated. */
  count: number;
  relationship_types: string[];
}

export interface RangeOut {
  kind: "commit" | "range";
  /** Older selected commit (range only). */
  from_sha: string | null;
  to_sha: string;
  /** Tree actually compared against (null = empty tree or unavailable). */
  base_sha: string | null;
  /** from_sha is an ancestor of to_sha. */
  linear: boolean;
}

export interface ChangesOut {
  range: RangeOut;
  complete: boolean;
  truncated: boolean;
  /** Sorted by name. */
  packages: ChangePackageOut[];
  /** Sorted by (package, qualified_name). */
  entities: ChangeEntityOut[];
  entity_edges: EntityEdgeOut[];
  /** Only between different packages; same-package dependencies appear at entity level only. */
  package_edges: PackageEdgeOut[];
  ghosts: string[];
  /** Changed paths not in any package. */
  outside: { count: number; sample: string[] };
  /** *.bak files. */
  ignored_count: number;
  totals: { packages: number; entities: number; entities_returned: number; files: number };
  last_scan: ScanRef | null;
  warnings: GitWarning[];
  limits: { max_entities: number; max_entity_edges: number; max_paths: number; max_outside_sample: number; max_changed_files: number };
}

export interface GitApi {
  status(iid: string): Promise<GitStatusOut>;
  commits(iid: string, query?: CommitQuery): Promise<CommitPageOut>;
  changes(iid: string, query: ChangesQuery): Promise<ChangesOut>;
}
