import { EVIDENCE_META, evidenceColor, packageColor, type EvidenceKind } from "./graphStyle";
import { useTheme } from "../../theme/themeStore";

const ORDER: EvidenceKind[] = ["server_reported", "static", "inferred", "unresolved", "error"];

const MAX_PACKAGES = 14;

/** `referenceEntities`: the graph shows entities the user added (asset view), so the thick border is explained for them too. */
export default function Legend({ packages = [], referenceEntities = false }: { packages?: string[]; referenceEntities?: boolean }) {
  const { tokens } = useTheme();
  const names = [...new Set(packages)].sort((a, b) => a.localeCompare(b));
  return (
    <div aria-label="Graph legend" className="rounded-md border border-line bg-panel/95 p-2 text-[11px] shadow-lg">
      <div className="mb-1 font-medium uppercase tracking-wider text-muted">Evidence</div>
      <ul className="space-y-1">
        {ORDER.map((k) => {
          const m = EVIDENCE_META[k];
          return (
            <li key={k} className="flex items-center gap-2" title={m.description} data-evidence={k}>
              <svg width="30" height="6" aria-hidden>
                <line x1="0" y1="3" x2="30" y2="3" stroke={evidenceColor(k, tokens)} strokeWidth="2" strokeDasharray={m.dash} />
              </svg>
              <span>{m.label}</span>
            </li>
          );
        })}
      </ul>
      {names.length > 0 && (
        <>
          <div className="mb-1 mt-2 border-t border-line pt-1 font-medium uppercase tracking-wider text-muted">Packages</div>
          <ul aria-label="Package colours" className="max-h-40 space-y-1 overflow-auto pr-1">
            {names.slice(0, MAX_PACKAGES).map((n) => (
              <li key={n} className="flex items-center gap-2" data-package={n}>
                <span aria-hidden className="h-3 w-3 shrink-0 rounded-sm" style={{ background: packageColor(n, tokens).stripe }} />
                <span className="truncate" title={n}>{n}</span>
              </li>
            ))}
            {names.length > MAX_PACKAGES && <li className="text-muted">+{names.length - MAX_PACKAGES} more</li>}
          </ul>
        </>
      )}
      <div className="mt-2 flex items-center gap-2 border-t border-line pt-1 text-muted" data-structure="member">
        <svg width="30" height="6" aria-hidden><line x1="0" y1="3" x2="30" y2="3" stroke={tokens.edgeStructure} strokeWidth="1.2" strokeDasharray="2 4" /></svg>
        <span>Package contains entity</span>
      </div>
      <div className="mt-2 flex items-center gap-2 border-t border-line pt-1 text-muted" data-reference-legend>
        <span aria-hidden className="h-3.5 w-5 shrink-0 rounded-sm border-[3px] border-accent" />
        <span>Thick border: reference package</span>
      </div>
      {referenceEntities && (
        <div className="mt-1 flex items-center gap-2 text-muted" data-reference-entity-legend>
          <span aria-hidden className="h-3.5 w-5 shrink-0 rounded-sm border-[3px] border-accent" />
          <span>Thick border: reference entity (added by you)</span>
        </div>
      )}
      <div className="mt-2 border-t border-line pt-1 text-muted">Direction: consumer to dependency</div>
    </div>
  );
}

