import { useState } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, ExternalLink, Package, X } from "lucide-react";
import type { Finding, FindingKind } from "../../api/releaseTypes";
import { AssetTypeIcon } from "../PackageTree/assetIcon";
import { groupFindings, involves, KIND_HINT, KIND_LABEL } from "./findings";

export interface ResultListProps {
  findings: Finding[];
  /** Package selected in the list or the graph: rows are filtered to it and its name is highlighted. */
  selectedPackage: string | null;
  onSelectPackage: (pkg: string | null) => void;
  /** Open an entity (asset id) in the explorer. */
  onOpen: (assetId: string) => void;
}

function PackageName({ name, selected, onSelect }: { name: string; selected: boolean; onSelect: (p: string) => void }) {
  return (
    <button
      onClick={() => onSelect(name)}
      title={`Show only findings with ${name}`}
      aria-pressed={selected}
      className={`flex shrink-0 items-center gap-1 rounded px-1 ${selected ? "bg-accent/25 text-ink" : "text-muted hover:bg-line hover:text-ink"}`}
    >
      <Package size={12} aria-hidden /> {name}
    </button>
  );
}

function TicketChips({ tickets, label }: { tickets: string[]; label: string }) {
  if (!tickets.length) return null;
  return (
    <span role="group" aria-label={label} className="flex flex-wrap gap-1">
      {tickets.map((t) => (
        <span key={t} className="rounded bg-line px-1.5 font-mono text-[11px] text-ink">{t}</span>
      ))}
    </span>
  );
}

function Row({ f, selectedPackage, onSelectPackage, onOpen }: { f: Finding } & Omit<ResultListProps, "findings">) {
  const highlighted = !!selectedPackage && involves(f, selectedPackage);
  const sel = (p: string) => p === selectedPackage;
  const dep = f.direction !== null && f.other !== null;
  const Arrow = f.direction === "used_by" ? ArrowLeft : ArrowRight;
  return (
    <li
      tabIndex={0}
      data-highlighted={highlighted || undefined}
      aria-label={`${f.entity.qualified_name} in ${f.package}${f.other?.qualified_name ? `, ${f.direction === "used_by" ? "used by" : f.direction === "uses" ? "uses" : "with"} ${f.other.qualified_name}` : ""}`}
      className={`group flex flex-col gap-1 border-b border-line px-3 py-1.5 text-xs focus:bg-line focus:outline-none ${highlighted ? "bg-accent/10" : ""}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <PackageName name={f.package} selected={sel(f.package)} onSelect={onSelectPackage} />
        <AssetTypeIcon type={f.entity.type} size={13} />
        <span className="truncate font-mono text-ink" title={`${f.entity.qualified_name} (${f.entity.type})`}>{f.entity.qualified_name}</span>
        {dep && f.other && (
          <>
            <Arrow size={13} className="shrink-0 text-accent" aria-hidden />
            <span className="sr-only">{f.direction === "used_by" ? "used by" : "uses"}</span>
            {f.other.package !== f.package && <PackageName name={f.other.package} selected={sel(f.other.package)} onSelect={onSelectPackage} />}
            {f.other.qualified_name && <span className="truncate font-mono text-ink">{f.other.qualified_name}</span>}
          </>
        )}
        <button
          onClick={() => onOpen(f.entity.id)}
          title={`Open ${f.entity.qualified_name} in the explorer`}
          aria-label={`Open ${f.entity.qualified_name} in explorer`}
          className="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 text-muted hover:bg-line hover:text-ink"
        >
          <ExternalLink size={12} aria-hidden /> Open in explorer
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-1 text-[11px] text-muted">
        {f.relationship_type && <span>{f.relationship_type}</span>}
        {f.pool_tickets.length > 0 && <span>pool</span>}
        <TicketChips tickets={f.pool_tickets} label="Pool tickets" />
      </div>
    </li>
  );
}

/** Findings grouped by kind (most severe first); groups collapse and keep that state while the result changes. */
export default function ResultList({ findings, selectedPackage, onSelectPackage, onOpen }: ResultListProps) {
  const [collapsed, setCollapsed] = useState<Partial<Record<FindingKind, boolean>>>({});
  const groups = groupFindings(findings, selectedPackage);
  const shown = selectedPackage ? findings.filter((f) => involves(f, selectedPackage)).length : findings.length;

  return (
    <div className="flex min-h-0 flex-col">
      {selectedPackage && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-1 text-xs">
          <span className="flex items-center gap-1 rounded bg-accent/25 py-0.5 pl-1.5 pr-0.5 text-ink">
            Package: {selectedPackage} ({shown})
            <button aria-label="Clear package filter" onClick={() => onSelectPackage(null)} className="rounded p-0.5 text-muted hover:bg-line hover:text-ink">
              <X size={11} />
            </button>
          </span>
          <span className="text-[11px] text-muted">of {findings.length} findings</span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {groups.map((g) => {
          const open = !collapsed[g.kind];
          const id = `release-group-${g.kind}`;
          return (
            <section key={g.kind} aria-labelledby={`${id}-h`}>
              <h3 id={`${id}-h`} className="sticky top-0 border-b border-line bg-panel">
                <button
                  aria-expanded={open}
                  aria-controls={id}
                  title={KIND_HINT[g.kind]}
                  onClick={() => setCollapsed((c) => ({ ...c, [g.kind]: open }))}
                  className="flex w-full items-center gap-1 px-2 py-1 text-left text-xs font-medium text-ink hover:bg-line"
                >
                  {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
                  {KIND_LABEL[g.kind]}
                  <span className="ml-1 rounded bg-line px-1.5 text-[10px] text-muted">{g.findings.length}</span>
                </button>
              </h3>
              {open && (
                <ul id={id} aria-label={KIND_LABEL[g.kind]}>
                  {g.findings.map((f, i) => (
                    <Row key={`${f.entity.id}|${f.other?.id ?? f.other?.package ?? ""}|${i}`} f={f} selectedPackage={selectedPackage} onSelectPackage={onSelectPackage} onOpen={onOpen} />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
        {selectedPackage && groups.length === 0 && <p className="p-3 text-xs text-muted">No findings with {selectedPackage}.</p>}
      </div>
    </div>
  );
}
