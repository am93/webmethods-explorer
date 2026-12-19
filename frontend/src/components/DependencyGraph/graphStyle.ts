import type { CSSProperties } from "react";
import type { GraphEdge } from "../../api/graphTypes";
import { getTheme, type Tokens } from "../../theme/themes";

/** Colours default to the Dark theme so pure helpers (and tests) need no theme context. */
const DARK = getTheme("dark").tokens;

export type EvidenceKind = "server_reported" | "static" | "inferred" | "unresolved" | "error";

export const EVIDENCE_META: Record<EvidenceKind, { label: string; dash?: string; description: string }> = {
  server_reported: { label: "Server reported", description: "Confirmed by the Integration Server" },
  static: { label: "Static analysis", dash: "7 4", description: "Derived from asset content" },
  inferred: { label: "Inferred", dash: "1.5 5", description: "Heuristic; not confirmed" },
  unresolved: { label: "Unresolved", dash: "6 4", description: "Target could not be resolved" },
  error: { label: "Extraction error", dash: "10 3 2 3", description: "Dependency data incomplete" },
};

const EVIDENCE_TOKEN = {
  server_reported: "evServerReported", static: "evStatic", inferred: "evInferred", unresolved: "evUnresolved", error: "evError",
} as const satisfies Record<EvidenceKind, keyof Tokens>;

/** Theme colour of an evidence class (resolved hex: also used in SVG attributes where var() is unreliable). */
export const evidenceColor = (k: EvidenceKind, tokens: Tokens = DARK): string => tokens[EVIDENCE_TOKEN[k]];

/** Evidence class of an edge. Inferred is never rendered like confirmed evidence. */
export function evidenceOf(e: Pick<GraphEdge, "confidence" | "resolution_status" | "has_error">): EvidenceKind {
  if (e.confidence === "unresolved" || e.resolution_status === "unresolved") return "unresolved";
  if (e.has_error || e.resolution_status === "error") return "error";
  return e.confidence;
}

export function edgeStyle(e: GraphEdge, opts: { dim?: boolean; hot?: boolean; selected?: boolean; tokens?: Tokens } = {}): CSSProperties {
  const kind = evidenceOf(e);
  const m = EVIDENCE_META[kind];
  return {
    stroke: evidenceColor(kind, opts.tokens),
    strokeDasharray: m.dash,
    strokeWidth: opts.selected || opts.hot ? 2.4 : 1.4,
    opacity: opts.dim ? 0.15 : 1,
  };
}

/** Stable colour per package name (same name -> same colour in every view and session).
 * 24 hues x 2 lightness levels per theme (darker on light themes); the tint is translucent. */
export function packageColor(name: string, tokens: Tokens = DARK): { stripe: string; tint: string } {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619) >>> 0;
  const hue = (h % 24) * 15;
  const light = (h >>> 8) % 2 === 0 ? tokens.pkgL1 : tokens.pkgL2;
  return { stripe: `hsl(${hue} 65% ${light}%)`, tint: `hsl(${hue} 65% ${light}% / ${tokens.pkgAlpha})` };
}

export function packageStyle(name: string, tokens: Tokens = DARK): CSSProperties {
  const c = packageColor(name, tokens);
  return { borderLeftWidth: 4, borderLeftColor: c.stripe, backgroundImage: `linear-gradient(${c.tint}, ${c.tint})` };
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
