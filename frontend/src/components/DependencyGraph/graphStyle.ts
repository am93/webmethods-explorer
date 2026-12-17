import type { CSSProperties } from "react";
import type { GraphEdge } from "../../api/graphTypes";

export type EvidenceKind = "server_reported" | "static" | "inferred" | "unresolved" | "error";

export const EVIDENCE_META: Record<EvidenceKind, { label: string; color: string; dash?: string; description: string }> = {
  server_reported: { label: "Server reported", color: "#7c8ba1", description: "Confirmed by the Integration Server" },
  static: { label: "Static analysis", color: "#4aa3ff", dash: "7 4", description: "Derived from asset content" },
  inferred: { label: "Inferred", color: "#a78bfa", dash: "1.5 5", description: "Heuristic; not confirmed" },
  unresolved: { label: "Unresolved", color: "#f26d6d", dash: "6 4", description: "Target could not be resolved" },
  error: { label: "Extraction error", color: "#e5a23c", dash: "10 3 2 3", description: "Dependency data incomplete" },
};

/** Evidence class of an edge. Inferred is never rendered like confirmed evidence. */
export function evidenceOf(e: Pick<GraphEdge, "confidence" | "resolution_status" | "has_error">): EvidenceKind {
  if (e.confidence === "unresolved" || e.resolution_status === "unresolved") return "unresolved";
  if (e.has_error || e.resolution_status === "error") return "error";
  return e.confidence;
}

export function edgeStyle(e: GraphEdge, opts: { dim?: boolean; hot?: boolean; selected?: boolean } = {}): CSSProperties {
  const m = EVIDENCE_META[evidenceOf(e)];
  return {
    stroke: m.color,
    strokeDasharray: m.dash,
    strokeWidth: opts.selected || opts.hot ? 2.4 : 1.4,
    opacity: opts.dim ? 0.15 : 1,
  };
}

export const ASSET_TYPES = [
  "flow", "java", "adapter_service", "adapter_notification", "adapter_connection", "adapter_listener", "document",
  "rest_descriptor", "schema", "trigger", "other",
] as const;
export const ASSET_TYPE_LABEL: Record<string, string> = {
  flow: "Flow service", java: "Java service", adapter_service: "Adapter service",
  adapter_notification: "Adapter notification", adapter_connection: "Adapter connection", adapter_listener: "Adapter listener", document: "Document type",
  rest_descriptor: "REST descriptor", schema: "Schema", trigger: "Trigger", other: "Other",
};
export const RELATIONSHIP_TYPES = ["references", "package_dependency", "invokes", "uses_document"];
export const CONFIDENCES = ["server_reported", "static", "inferred", "unresolved"] as const;
export const RESOLUTIONS = ["resolved", "unresolved", "error"] as const;
