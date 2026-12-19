/** Release check (ticket pool) types - field for field the pydantic models of backend/app/api/release_check*.py. */

export interface PoolTicketOut {
  ticket: string;
  /** Non-removed assets carrying the ticket (0 = no assets found with this ticket). */
  asset_count: number;
  /** Distinct packages of those assets (per ticket; the pool has no distinct total). */
  package_count: number;
}

export interface PoolOut {
  tickets: PoolTicketOut[];
  total: number;
  max_tickets: number;
}

export type FindingKind =
  | "shared_entity"
  | "depends_on_pool_entity"
  | "used_by_pool_entity"
  | "depends_on_pool_package"
  | "used_by_pool_package"
  | "shared_package";

export interface FindingEntity {
  id: string;
  qualified_name: string;
  type: string;
  package: string;
  tickets: string[];
}

export interface FindingOther {
  id: string | null;
  qualified_name: string | null;
  package: string;
  tickets: string[];
}

export interface Finding {
  kind: FindingKind;
  severity: number;
  /** The new ticket's side. */
  package: string;
  entity: FindingEntity;
  other: FindingOther | null;
  pool_tickets: string[];
  relationship_type: string | null;
  direction: "uses" | "used_by" | null;
}

export interface ReleaseGNode {
  /** "pkg:<name>" */
  id: string;
  package: string;
  role: "pool" | "new";
  state: "match" | "dimmed" | "new";
  pool_tickets: string[];
  new_entity_count: number;
  finding_count: number;
}

export interface ReleaseGEdge {
  source: string;
  target: string;
  kind: FindingKind;
  count: number;
}

export interface ReleaseSummary {
  shared_entity: number;
  depends_on_pool_entity: number;
  used_by_pool_entity: number;
  depends_on_pool_package: number;
  used_by_pool_package: number;
  shared_package: number;
  total: number;
  conflicting_pool_packages: number;
  new_ticket_entities: number;
  new_ticket_packages: number;
}

export interface ReleaseCheckOut {
  ticket: string;
  pool: string[];
  summary: ReleaseSummary;
  findings: Finding[];
  graph: { nodes: ReleaseGNode[]; edges: ReleaseGEdge[] };
  warnings: string[];
  truncated: boolean;
}

export interface ReleaseApi {
  getPool(iid: string): Promise<PoolOut>;
  replacePool(iid: string, tickets: string[]): Promise<PoolOut>;
  addToPool(iid: string, tickets: string[]): Promise<PoolOut>;
  removeFromPool(iid: string, ticket: string): Promise<void>;
  check(iid: string, ticket: string): Promise<ReleaseCheckOut>;
}
