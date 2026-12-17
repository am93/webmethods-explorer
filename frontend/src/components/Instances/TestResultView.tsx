import { CheckCircle2, XCircle } from "lucide-react";
import type { ErrorCategory, TestResult } from "../../api/managementTypes";

export const CATEGORY_HINTS: Record<ErrorCategory, { label: string; hint: string }> = {
  auth: { label: "Authentication failed", hint: "Check the username and password. The account must be allowed to log in to Integration Server." },
  permission: { label: "Permission denied", hint: "The user can log in but lacks access to the required services or ACLs. Use an account in a group that may list packages and read assets." },
  timeout: { label: "Timed out", hint: "The server did not answer in time. Increase the timeout, check load on the server, or verify host and port." },
  tls: { label: "TLS / certificate problem", hint: "Provide a CA bundle path that trusts the server certificate, or (not recommended) disable certificate verification." },
  network: { label: "Network error", hint: "Host unreachable or connection refused. Check host, port, protocol (http/https), VPN and firewall." },
  http: { label: "Unexpected HTTP response", hint: "The server answered with an HTTP error. Verify the port belongs to Integration Server and the protocol is correct." },
  other: { label: "Other error", hint: "See the step details below for more information." },
};

export function TestResultView({ result }: { result: TestResult }) {
  const cat = result.error_category ? CATEGORY_HINTS[result.error_category] ?? CATEGORY_HINTS.other : null;
  return (
    <div role="status" aria-label="Connection test result" className="mt-3 rounded border border-line bg-surface p-3 text-xs">
      <div className={`mb-2 flex items-center gap-1.5 font-medium ${result.ok ? "text-emerald-400" : "text-red-400"}`}>
        {result.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
        {result.ok ? "Connection OK" : "Connection failed"}
        {result.server_version && <span className="ml-2 font-mono text-muted">Server {result.server_version}</span>}
      </div>
      <ol className="space-y-1">
        {result.steps.map((s, i) => (
          <li key={i} className="flex items-start gap-1.5">
            {s.ok ? <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-emerald-400" aria-label="passed" /> : <XCircle size={12} className="mt-0.5 shrink-0 text-red-400" aria-label="failed" />}
            <span><span className="font-medium">{s.name}</span>{s.detail && <span className="text-muted"> - {s.detail}</span>}</span>
          </li>
        ))}
      </ol>
      {!result.ok && cat && (
        <div className="mt-2 rounded border border-red-500/30 bg-red-500/10 p-2">
          <div className="font-medium text-red-300">{cat.label}</div>
          <div className="text-muted">{cat.hint}</div>
        </div>
      )}
    </div>
  );
}
