// Shapes mirror docs/API_CONTRACT.md (authoritative).
export type Confidence = "server_reported" | "static" | "inferred" | "unresolved";
export type ResolutionStatus = "resolved" | "unresolved" | "error";
export type ExtractionStatus = "ok" | "partial" | "error";

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface InstanceOut {
  id: string;
  name: string;
  scan_config: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface PackageOut {
  id: string;
  name: string;
  version: string | null;
  enabled: boolean;
  description: string | null;
  asset_count: number;
  last_scanned_at: string | null;
  coverage: { assets_total: number; assets_with_dependency_errors: number; ratio: number };
}

/** A change ticket of a package's entities and how many of them (non-removed) carry it. */
export interface PackageTicket {
  ticket: string;
  asset_count: number;
}

export interface PackageTicketsOut {
  package: string;
  /** Naturally sorted: by prefix, then by number (XYZ-2 before XYZ-10). */
  tickets: PackageTicket[];
}

export interface TreeNode {
  kind: "folder" | "asset" | "group";
  key: string;
  label: string;
  asset_type?: string | null;
  asset_id?: string | null;
  child_count?: number | null;
}
export interface TreeResponse {
  nodes: TreeNode[];
}

export interface AssetOut {
  id: string;
  instance_id: string;
  package_name: string;
  qualified_name: string;
  namespace_path: string;
  name: string;
  asset_type: string;
  subtype: string | null;
  display_name: string | null;
  description: string | null;
  visibility: string | null;
  deprecated: boolean | null;
  version: string | null;
  tags: string[] | null;
  checksum: string | null;
  first_discovered_at: string | null;
  last_scanned_at: string | null;
  last_modified_at: string | null;
  extraction_status: ExtractionStatus;
  extraction_error: string | null;
  references_error: string | null;
  dependents_error: string | null;
  /** Latest date (ISO `YYYY-MM-DD`) of the change lines in the node comment (else of a free-form ticket's line), or null. */
  last_change_date: string | null;
  /** Ticket numbers (upper-case) found in the node comment: change lines, then free-form tickets such as TSK-1234. */
  tickets: string[];
}
export interface AssetDetail extends AssetOut {
  raw?: unknown;
}

export interface AssetTypeCount {
  asset_type: string;
  count: number;
}

export interface DependencyOut {
  id: string;
  source_asset_id: string;
  target_asset_id: string | null;
  source_package: string;
  target_package: string | null;
  target_ref: string | null;
  relationship_type: string;
  discovery_method: string;
  evidence_source: string | null;
  confidence: Confidence;
  resolution_status: ResolutionStatus;
  extracted_at: string | null;
  evidence: unknown;
}
export interface DependencyList {
  items: DependencyOut[];
  truncated: boolean;
}

export type DeprecatedFilter = "any" | "true" | "false";
export interface SearchFilters {
  package: string;
  type: string;
  deprecated: DeprecatedFilter;
  extraction_status: "" | ExtractionStatus;
}
export interface SearchQuery {
  q: string;
  instance_id?: string | null;
  filters: SearchFilters;
  /** Ticket number filter (whole name, case-insensitive); omitted when blank. */
  ticket?: string;
  limit?: number;
  offset?: number;
}

export interface InventoryApi {
  listInstances(): Promise<InstanceOut[]>;
  /** `ticket` (optional): only the packages holding an asset with that ticket number. */
  listPackages(instanceId: string, ticket?: string): Promise<Page<PackageOut>>;
  /** `ticket` (optional): only the assets with that ticket number and the folders leading to them. */
  packageTree(instanceId: string, pkg: string, path: string, ticket?: string): Promise<TreeResponse>;
  /** Distinct tickets of the package's entities with entity counts; ignores any Ticket filter. */
  packageTickets(instanceId: string, pkg: string): Promise<PackageTicketsOut>;
  asset(id: string): Promise<AssetDetail>;
  search(query: SearchQuery): Promise<Page<AssetOut>>;
  assetTypes(instanceId: string): Promise<AssetTypeCount[]>;
  /** Assets of one package with an extraction problem or incomplete dependency information. */
  problemAssets(instanceId: string, pkg: string, limit: number): Promise<Page<AssetOut>>;
  /** One page (max 500) of the non-removed assets with that ticket across all packages, ordered by package and name. */
  ticketAssets(instanceId: string, ticket: string, limit: number, offset: number): Promise<Page<AssetOut>>;
  dependencies(id: string, direction: "outgoing" | "incoming"): Promise<DependencyList>;
}
