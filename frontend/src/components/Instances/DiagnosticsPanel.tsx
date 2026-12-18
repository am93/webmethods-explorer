import { useState } from "react";
import { Copy, Download, Loader2, Stethoscope } from "lucide-react";
import { useDiagnostics } from "../../hooks/useInstances";
import { btn, input } from "./Modal";

/** Runs the read-only probes and shows the JSON so it can be copied/saved and shared for troubleshooting. */
export default function DiagnosticsPanel({ instanceId, folder = false }: { instanceId: string; folder?: boolean }) {
  const diag = useDiagnostics();
  const [copied, setCopied] = useState(false);
  const text = diag.data ? JSON.stringify(diag.data, null, 2) : "";

  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "webmethods-explorer-diagnostics.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mt-3">
      <button type="button" className={btn} disabled={diag.isPending} onClick={() => diag.mutate(instanceId)}>
        {diag.isPending ? <Loader2 size={13} className="animate-spin" /> : <Stethoscope size={13} />} Save diagnostics
      </button>
      <span className="ml-2 text-[11px] text-muted">
        {folder ? "Counts the file kinds and XML element names in the folder (no file or asset names)." : "Probes the read-only endpoints once each and records the raw answers."}
      </span>
      {diag.error && <div role="alert" className="mt-2 text-xs text-red-400">Diagnostics failed: {(diag.error as Error).message}</div>}
      {diag.data && (
        <div className="mt-2 space-y-1" aria-label="Diagnostics result">
          <div className="text-[11px] text-amber-300">
            {folder
              ? "Structure only: counts and XML element names. It contains no file names, asset names or file contents."
              : "Contains short excerpts of server responses (such as package names). Passwords are never included. Review before sharing."}
          </div>
          <textarea readOnly className={`${input} h-40 w-full font-mono text-[11px]`} value={text} aria-label="Diagnostics JSON" />
          <div className="flex gap-2">
            <button type="button" className={btn} onClick={copy}><Copy size={12} /> {copied ? "Copied" : "Copy"}</button>
            <button type="button" className={btn} onClick={download}><Download size={12} /> Download .json</button>
          </div>
        </div>
      )}
    </div>
  );
}
