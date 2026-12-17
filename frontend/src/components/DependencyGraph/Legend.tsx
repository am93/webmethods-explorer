import { EVIDENCE_META, type EvidenceKind } from "./graphStyle";

const ORDER: EvidenceKind[] = ["server_reported", "static", "inferred", "unresolved", "error"];

export default function Legend() {
  return (
    <div aria-label="Graph legend" className="rounded-md border border-line bg-panel/95 p-2 text-[11px] shadow-lg">
      <div className="mb-1 font-medium uppercase tracking-wider text-muted">Evidence</div>
      <ul className="space-y-1">
        {ORDER.map((k) => {
          const m = EVIDENCE_META[k];
          return (
            <li key={k} className="flex items-center gap-2" title={m.description} data-evidence={k}>
              <svg width="30" height="6" aria-hidden>
                <line x1="0" y1="3" x2="30" y2="3" stroke={m.color} strokeWidth="2" strokeDasharray={m.dash} />
              </svg>
              <span>{m.label}</span>
            </li>
          );
        })}
      </ul>
      <div className="mt-2 border-t border-line pt-1 text-muted">Direction: consumer to dependency</div>
    </div>
  );
}

