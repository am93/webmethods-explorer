import { parseTs } from "../../api/time";
import { useEffect, useState } from "react";
import { Ban, Loader2, Play } from "lucide-react";
import { ApiError } from "../../api/http";
import type { ScanKind, ScanOut } from "../../api/managementTypes";
import { useInstances } from "../../hooks/useInventory";
import { usePackages } from "../../hooks/useInventory";
import { isActive, useCancelScan, useScan, useScans, useStartScan } from "../../hooks/useScans";
import { selectionStore, useSelection } from "../../stores/selectionStore";
import { Modal, btn, btnPrimary, fmtDuration, fmtTime, input } from "../Instances/Modal";
import ScanErrors from "./ScanErrors";
import { ScanStatusBadge } from "./ScanStatusBadge";

const COUNTERS: [keyof ScanOut, string][] = [
  ["packages_scanned", "Packages"], ["assets_discovered", "Discovered"], ["assets_updated", "Updated"],
  ["assets_unchanged", "Unchanged"], ["assets_removed", "Removed"], ["dependencies_discovered", "Dependencies"],
  ["unresolved_references", "Unresolved"], ["extraction_errors", "Extraction errors"], ["api_errors", "Scan errors"],
];

function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [enabled]);
  return now;
}

const fmtElapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

const fmtSec = (v: number) => (v < 10 ? `${v.toFixed(1)} s` : `${Math.round(v)} s`);

/** One compact line: where the time of a scan went (helps to find the bottleneck of a slow disk). */
export function timingText(p: NonNullable<ScanOut["progress"]>): string | null {
  const t = p.timing;
  if (!t) return null;
  const parts: string[] = [];
  if (t.listing_s !== undefined) parts.push(`listing ${fmtSec(t.listing_s)}`);
  if (t.read_parse_s !== undefined) {
    parts.push(`read ${fmtSec(t.read_parse_s)}${t.read_parse_wall_s !== undefined ? ` (${fmtSec(t.read_parse_wall_s)} elapsed)` : ""}`);
  }
  if (t.persist_s !== undefined) parts.push(`save ${fmtSec(t.persist_s)}`);
  if (t.dependencies_s !== undefined) parts.push(`dependencies ${fmtSec(t.dependencies_s)}`);
  if (t.code_analysis_s !== undefined) parts.push(`code search ${fmtSec(t.code_analysis_s)}`);
  if (t.removal_s !== undefined) parts.push(`removal ${fmtSec(t.removal_s)}`);
  if (!parts.length) return null;
  let text = `Timing: ${parts.join(", ")}`;
  if (t.files_opened !== undefined) {
    text += ` · ${t.files_opened.toLocaleString("en-US")} files, ${((t.bytes_read ?? 0) / 1048576).toFixed(1)} MB read`;
  }
  if (p.concurrency) text += ` · ${p.concurrency} in parallel`;
  return text;
}

function ScanDetail({ scan }: { scan: ScanOut }) {
  const cancel = useCancelScan();
  const active = isActive(scan);
  const now = useNow(active);
  const p = scan.progress;
  const cancelling = active && (cancel.isSuccess || p?.phase === "cancelling");
  const elapsed = scan.started_at ? now - (parseTs(scan.started_at)?.getTime() ?? now) : null;
  const sinceUpdate = p?.updated_at ? now - (parseTs(p.updated_at)?.getTime() ?? now) : null;
  const stale = sinceUpdate !== null && sinceUpdate > 20_000;
  const pct = p && p.packages_total > 0 ? Math.round((p.packages_done / p.packages_total) * 100) : 0;
  const hasErrors = scan.extraction_errors + scan.api_errors > 0;
  return (
    <section aria-label="Scan details" className="rounded border border-line p-3">
      <div className="mb-2 flex items-center gap-2">
        <ScanStatusBadge status={scan.status} />
        <span className="text-xs">{scan.kind}{scan.target_package ? `: ${scan.target_package}` : ""} scan</span>
        <span className="text-[11px] text-muted">
          {fmtTime(scan.started_at)} - {active && elapsed !== null ? `running ${fmtElapsed(elapsed)}` : fmtDuration(scan.duration_s)}
        </span>
        {active && (
          <button className={`${btn} ml-auto`} disabled={cancel.isPending || cancelling} onClick={() => cancel.mutate(scan.id)}>
            {cancelling || cancel.isPending ? <Loader2 size={12} className="animate-spin" /> : <Ban size={12} />}
            {cancelling || cancel.isPending ? "Cancelling…" : "Cancel scan"}
          </button>
        )}
      </div>
      {cancel.error && <div role="alert" className="mb-2 text-xs text-red-400">{(cancel.error as Error).message}</div>}
      {active && (
        <div className="mb-3">
          <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded bg-line">
            <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-1 text-[11px] text-muted" data-testid="scan-status-line">
            {p
              ? `${p.phase}: ${p.packages_done}/${p.packages_total} packages${p.activity ? ` · ${p.activity}` : ""}`
              : "Waiting to start…"}
          </div>
          {!!p?.in_progress?.length && (
            <div className="mt-0.5 text-[11px] text-muted">
              Working on: <span className="font-mono text-ink">{p.in_progress.slice(0, 6).join(", ")}{p.in_progress.length > 6 ? ` +${p.in_progress.length - 6} more` : ""}</span>
            </div>
          )}
          {cancelling && (
            <div role="status" className="mt-1 text-[11px] text-amber-300">
              Cancel requested. Stopping after the current package; already-saved packages are kept and nothing will be marked removed.
            </div>
          )}
          {stale && !cancelling && (
            <div role="alert" className="mt-1 text-[11px] text-amber-300">
              No progress update for {fmtElapsed(sinceUpdate!)}. The server may be slow or unresponsive.
            </div>
          )}
        </div>
      )}
      <dl className="grid grid-cols-3 gap-2 text-xs">
        {COUNTERS.map(([k, label]) => (
          <div key={k} className="rounded bg-surface px-2 py-1">
            <dt className="text-[11px] text-muted">{label}</dt>
            <dd className="font-mono" data-testid={`counter-${k}`}>{String(scan[k] ?? 0)}</dd>
          </div>
        ))}
      </dl>
      {p && timingText(p) && (
        <p className="mt-2 text-[11px] text-muted" data-testid="scan-timing">{timingText(p)}</p>
      )}
      {!active && !scan.complete && (
        <p className="mt-2 text-[11px] text-amber-300">
          This scan did not complete ({scan.status}). A partial scan never removes assets: nothing was marked as removed.
        </p>
      )}
      {!active && hasErrors && (
        <div className="mt-3">
          <h3 className="mb-1 text-xs font-medium">Errors</h3>
          <ScanErrors scanId={scan.id} />
        </div>
      )}
    </section>
  );
}

export default function ScansPanel({ initialInstanceId, onClose }: { initialInstanceId?: string | null; onClose: () => void }) {
  const instances = useInstances();
  const storeInstance = useSelection((s) => s.instanceId);
  const [picked, setPicked] = useState<string | null>(initialInstanceId ?? null);
  const list = instances.data ?? [];
  const instanceId = picked && list.some((i) => i.id === picked) ? picked : (storeInstance ?? list[0]?.id ?? null);

  const [kind, setKind] = useState<ScanKind>("incremental");
  const selectedPackage = useSelection((s) => s.activePackage);
  const [pkg, setPkg] = useState(selectedPackage ?? "");
  const [viewId, setViewId] = useState<string | null>(null);
  const [startedId, setStartedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const packages = usePackages(kind === "package" ? instanceId : null);
  const codeKind: ScanKind = kind === "incremental" ? "code_incremental" : "code";
  const history = useScans(instanceId, { limit: 25 });
  const start = useStartScan();

  const activeInList = history.data?.items.find(isActive)?.id ?? null;
  const shownId = viewId ?? startedId ?? activeInList ?? history.data?.items[0]?.id ?? null;
  const shown = useScan(shownId);
  const scan = shown.data ?? history.data?.items.find((s) => s.id === shownId);
  const busy = !!activeInList || isActive(scan);

  useEffect(() => {
    setViewId(null);
    setStartedId(null);
    setNotice(null);
  }, [instanceId]);

  const pkgNames = packages.data?.items.map((p) => p.name) ?? [];
  const chosenPkg = pkgNames.includes(pkg) ? pkg : (pkgNames[0] ?? "");

  const run = (k: ScanKind = kind) => {
    if (!instanceId) return;
    setNotice(null);
    start.mutate(
      { instanceId, kind: k, pkg: k === "package" || (k.startsWith("code") && kind === "package") ? chosenPkg : undefined },
      {
        onSuccess: (s) => { setStartedId(s.id); setViewId(null); },
        onError: (err) => {
          if (err instanceof ApiError && err.status === 409) {
            setNotice("A scan is already queued or running for this instance. Showing it below.");
            setViewId(null);
          } else if (err instanceof ApiError && err.status === 404) {
            setNotice("This instance no longer exists.");
          }
        },
      },
    );
  };

  const startErr = start.error && !(start.error instanceof ApiError && (start.error.status === 409 || start.error.status === 404)) ? (start.error as Error).message : null;

  return (
    <Modal title="Scans" onClose={onClose} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-muted">
            <span className="mb-1 block">Instance</span>
            <select
              className={input}
              value={instanceId ?? ""}
              onChange={(e) => { setPicked(e.target.value); selectionStore.setInstance(e.target.value); }}
            >
              {list.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
          </label>
          <fieldset className="text-xs text-muted">
            <legend className="mb-1">Scan type</legend>
            <div className="flex gap-3 py-1 text-ink">
              {(["incremental", "full", "package"] as const).map((k) => (
                <label key={k} className="flex items-center gap-1">
                  <input type="radio" name="scan-kind" checked={kind === k} onChange={() => setKind(k)} />
                  {k === "incremental" ? "Incremental" : k === "full" ? "Full" : "Package"}
                </label>
              ))}
            </div>
          </fieldset>
          {kind === "package" && (
            <label className="text-xs text-muted">
              <span className="mb-1 block">Package</span>
              <select className={input} value={chosenPkg} onChange={(e) => setPkg(e.target.value)} disabled={!pkgNames.length}>
                {pkgNames.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
          <button className={btnPrimary} onClick={() => run()} disabled={!instanceId || start.isPending || busy || (kind === "package" && !chosenPkg)}>
            {start.isPending ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} Start scan
          </button>
          <button
            className={btn}
            onClick={() => run(codeKind)}
            disabled={!instanceId || start.isPending || busy || (kind === "package" && !chosenPkg)}
            title={`Only searches Java sources and adapter/trigger files for references to known assets; does not re-read the packages. ${
              kind === "package" ? `Scope: package ${chosenPkg}.` : kind === "incremental" ? "Scope: only packages whose files changed since their last code scan." : "Scope: all packages."
            }`}
          >
            Re-scan code only{kind === "package" ? " (package)" : kind === "incremental" ? " (changed)" : " (all)"}
          </button>
        </div>
        <p className="text-[11px] text-muted">
          "Re-scan code only" repeats just the text search of Java and similar files over the already scanned inventory, for the scan type chosen above: Package = the selected package, Incremental = packages whose files or set of known assets changed since their last code scan, Full = all packages. Incremental skips assets whose checksum is unchanged. Only a complete scan can mark assets as removed; a partial, failed, cancelled or interrupted scan never removes assets.
        </p>
        {!list.length && <div className="text-xs text-muted">No instances configured.</div>}
        {notice && <div role="alert" className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-300">{notice}</div>}
        {startErr && <div role="alert" className="text-xs text-red-400">Could not start scan: {startErr}</div>}

        {scan && <ScanDetail scan={scan} />}

        <section aria-label="Scan history">
          <h3 className="mb-1 text-xs font-medium">History</h3>
          {history.error && <div role="alert" className="text-xs text-red-400">Failed to load history: {(history.error as Error).message}</div>}
          {history.data && !history.data.items.length && <div className="text-xs text-muted">No scans yet.</div>}
          {!!history.data?.items.length && (
            <table className="w-full text-left text-[11px]">
              <thead className="text-muted">
                <tr><th className="py-1 pr-2">Started</th><th className="pr-2">Type</th><th className="pr-2">Status</th><th className="pr-2">Duration</th><th className="pr-2">Pkgs</th><th className="pr-2">New</th><th className="pr-2">Upd</th><th className="pr-2">Rem</th><th>Errors</th></tr>
              </thead>
              <tbody>
                {history.data.items.map((s) => (
                  <tr
                    key={s.id}
                    tabIndex={0}
                    aria-selected={s.id === shownId}
                    onClick={() => setViewId(s.id)}
                    onKeyDown={(e) => e.key === "Enter" && setViewId(s.id)}
                    className={`cursor-pointer border-t border-line hover:bg-line/50 ${s.id === shownId ? "bg-accent/10" : ""}`}
                  >
                    <td className="py-1 pr-2">{fmtTime(s.started_at)}</td>
                    <td className="pr-2">{s.kind}{s.target_package ? `: ${s.target_package}` : ""}</td>
                    <td className="pr-2"><ScanStatusBadge status={s.status} /></td>
                    <td className="pr-2">{fmtDuration(s.duration_s)}</td>
                    <td className="pr-2">{s.packages_scanned}</td>
                    <td className="pr-2">{s.assets_discovered}</td>
                    <td className="pr-2">{s.assets_updated}</td>
                    <td className="pr-2">{s.assets_removed}</td>
                    <td>{s.extraction_errors + s.api_errors}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </Modal>
  );
}
