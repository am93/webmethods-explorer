export type Confidence = "server_reported" | "static" | "inferred" | "unresolved";
export type ResolutionStatus = "resolved" | "unresolved" | "error";
export type GraphLevel = "package" | "entity";
export type GraphDirection = "outgoing" | "incoming" | "both";
export type GraphNodeKind = "package" | "asset" | "unresolved";

export interface GraphFilters {
  asset_types?: string[];
  packages?: string[];
  relationship_types?: string[];
  discovery_methods?: string[];
  confidences?: Confidence[];
  resolution_statuses?: ResolutionStatus[];
  /** UI only: show dependencies between assets of the same package (default off = hidden). */
  show_intra_package?: boolean;
}

/** Show only the entities of `package` related to the reference package `anchor` (see backend RelatedExpansion). */
export interface RelatedExpansion {
  anchor: string;
  package: string;
  direction: "outgoing" | "incoming";
}

/** Entity on the other side of a relation, for hover info. used_by: it uses this entity; uses: this entity uses it. */
export interface RelatedRef {
  direction: "used_by" | "uses";
  package: string;
  label: string;
  qualified_name: string;
  relationship_type: string;
}

export interface GraphRequest {
  instance_id: string;
  level: GraphLevel;
  seeds: string[];
  direction: GraphDirection;
  depth: number;
  expand_packages: string[];
  expand_related?: RelatedExpansion[];
  filters: GraphFilters;
  max_nodes: number;
}

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  package: string;
  asset_type?: string;
  asset_id?: string;
  expandable: boolean;
  expanded: boolean;
  /** Package takes part in a related-entities expansion. */
  related_open?: boolean;
  related?: RelatedRef[];
  extraction_status?: "ok" | "partial" | "error";
  coverage?: number | null;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  relationship_type: string;
  confidence: Confidence;
  resolution_status: ResolutionStatus;
  discovery_methods: string[];
  count: number;
  has_error: boolean;
  /** Drawn by the client only: "member" = package -> one of its shown entities, "link" = reference <-> related package. */
  synthetic?: "member" | "link";
}

export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
  stats: { nodes: number; edges: number; unresolved: number };
}
