import type { ScanStatus } from "../../api/managementTypes";

const STYLES: Record<ScanStatus, { cls: string; label: string }> = {
  queued: { cls: "border-line text-muted", label: "Queued" },
  running: { cls: "border-accent/60 bg-accent/15 text-accent", label: "Running" },
  succeeded: { cls: "border-emerald-500/40 bg-emerald-500/10 text-emerald-400", label: "Succeeded" },
  partial: { cls: "border-amber-500/40 bg-amber-500/10 text-amber-300", label: "Partial" },
  failed: { cls: "border-red-500/40 bg-red-500/10 text-red-400", label: "Failed" },
  cancelled: { cls: "border-line bg-line/40 text-muted", label: "Cancelled" },
  interrupted: { cls: "border-orange-500/40 bg-orange-500/10 text-orange-300", label: "Interrupted" },
};

export function ScanStatusBadge({ status }: { status: ScanStatus }) {
  const s = STYLES[status] ?? { cls: "border-line text-muted", label: status };
  return <span className={`inline-block rounded border px-1.5 py-px text-[11px] ${s.cls}`}>{s.label}</span>;
}
