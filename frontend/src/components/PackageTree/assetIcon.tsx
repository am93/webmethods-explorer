import { Box, Cog, Coffee, FileText, Plug, Workflow, Zap, type LucideIcon } from "lucide-react";
import type { ExtractionStatus } from "../../api/inventoryTypes";

/** Asset type strings are not fully known ([U] in ARCHITECTURE.md): match loosely, fall back to Box. */
export function iconForAssetType(type: string | null | undefined): LucideIcon {
  const t = (type ?? "").toLowerCase();
  if (t.includes("java")) return Coffee;
  if (t.includes("flow") || t.includes("service") && !t.includes("adapter")) return Workflow;
  if (t.includes("doc")) return FileText;
  if (t.includes("adapter") || t.includes("connection") || t.includes("listener")) return Plug;
  if (t.includes("trigger") || t.includes("notification")) return Zap;
  if (t.includes("config") || t.includes("schema")) return Cog;
  return Box;
}

export function AssetTypeIcon({ type, size = 14, className }: { type?: string | null; size?: number; className?: string }) {
  const Icon = iconForAssetType(type);
  return <Icon size={size} className={className ?? "shrink-0 text-muted"} aria-hidden />;
}

const STATUS_STYLE: Record<ExtractionStatus, string> = {
  ok: "border-emerald-700/60 text-emerald-400",
  partial: "border-amber-700/60 text-amber-400",
  error: "border-red-700/60 text-red-400",
};
export function ExtractionBadge({ status }: { status: ExtractionStatus }) {
  return (
    <span className={`rounded border px-1 text-[10px] uppercase tracking-wide ${STATUS_STYLE[status]}`} title={`Extraction ${status}`}>
      {status === "ok" ? "ok" : status}
    </span>
  );
}
