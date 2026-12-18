import { CheckCircle2, XCircle } from "lucide-react";
import type { TestResult } from "../../api/managementTypes";

export function TestResultView({ result }: { result: TestResult }) {
  return (
    <div role="status" aria-label="Folder test result" className="mt-3 rounded border border-line bg-surface p-3 text-xs">
      <div className={`mb-2 flex items-center gap-1.5 font-medium ${result.ok ? "text-emerald-400" : "text-red-400"}`}>
        {result.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
        {result.ok ? "Folder OK" : "Folder cannot be read"}
      </div>
      <ol className="space-y-1">
        {result.steps.map((s, i) => (
          <li key={i} className="flex items-start gap-1.5">
            {s.ok ? <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-emerald-400" aria-label="passed" /> : <XCircle size={12} className="mt-0.5 shrink-0 text-red-400" aria-label="failed" />}
            <span><span className="font-medium">{s.name}</span>{s.detail && <span className="text-muted"> - {s.detail}</span>}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
