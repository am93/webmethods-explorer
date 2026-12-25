import { RefreshCw } from "lucide-react";
import { isActive, useInvalidateOnFinish, useScans } from "../../hooks/useScans";
import { dialogStore } from "../Instances/dialogStore";
import { ScanStatusBadge } from "./ScanStatusBadge";

/** Compact per-instance scan status + entry point to the scans panel. */
export default function ScanChip({ instanceId }: { instanceId: string }) {
  const q = useScans(instanceId, { limit: 1, pollMs: 3000, idleMs: 30_000 });
  const latest = q.data?.items?.[0];
  useInvalidateOnFinish(latest, q.data ? instanceId : undefined);
  return (
    <div className="flex items-center gap-1.5 text-[11px] text-muted">
      {latest ? <ScanStatusBadge status={latest.status} /> : <span>Never scanned</span>}
      {latest && isActive(latest) && latest.progress && latest.progress.packages_total > 0 && (
        <span>{latest.progress.packages_done}/{latest.progress.packages_total}</span>
      )}
      <button
        onClick={() => dialogStore.open("scans", { instanceId })}
        className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-line hover:text-ink"
        title="Open scans"
      >
        <RefreshCw size={11} /> Scan
      </button>
    </div>
  );
}
