import { useState } from "react";
import { useScanErrors } from "../../hooks/useScans";
import { btn, fmtTime } from "../Instances/Modal";

const LIMIT = 20;

export default function ScanErrors({ scanId }: { scanId: string }) {
  const [offset, setOffset] = useState(0);
  const q = useScanErrors(scanId, offset);
  if (q.isLoading) return <div className="text-xs text-muted">Loading errors…</div>;
  if (q.error) return <div role="alert" className="text-xs text-red-400">Failed to load errors: {(q.error as Error).message}</div>;
  const page = q.data;
  if (!page || !page.total) return <div className="text-xs text-muted">No error details. They are kept only for the 20 most recent scans of an instance.</div>;
  return (
    <div>
      <table className="w-full text-left text-[11px]" aria-label="Scan errors">
        <thead className="text-muted">
          <tr><th className="py-1 pr-2">Phase</th><th className="pr-2">Category</th><th className="pr-2">Package / asset</th><th className="pr-2">Message</th><th>Time</th></tr>
        </thead>
        <tbody>
          {page.items.map((e) => (
            <tr key={e.id} className="border-t border-line align-top">
              <td className="py-1 pr-2">{e.phase}</td>
              <td className="pr-2">{e.category}</td>
              <td className="pr-2 font-mono">{[e.package_name, e.asset_name].filter(Boolean).join(" / ") || "-"}</td>
              <td className="pr-2 break-words">{e.message}</td>
              <td className="whitespace-nowrap text-muted">{fmtTime(e.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex items-center gap-2 text-[11px] text-muted">
        <span>{offset + 1}-{Math.min(offset + LIMIT, page.total)} of {page.total}</span>
        <button className={btn} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LIMIT))}>Previous</button>
        <button className={btn} disabled={offset + LIMIT >= page.total} onClick={() => setOffset(offset + LIMIT)}>Next</button>
      </div>
    </div>
  );
}
