import { useCallback, useMemo, useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { ApiError } from "../../../api/http";
import type { ChangesOut, GitStatusOut } from "../../../api/gitTypes";
import type { CommitSelection } from "../../../stores/gitStore";
import { useOpenInExplorer } from "../../ReleaseCheck/openInExplorer";
import { errorText, useGitChanges } from "../useGit";
import ChangesFlow from "./ChangesFlow";
import ChangesLegend from "./ChangesLegend";
import ChangesList, { OutsideNote } from "./ChangesList";
import { buildModel, canExpand, mergedWarnings, rangeText, type GraphMode } from "./model";

/**
 * Props of the changes pane (right side of the Changes view). Stable interface: the pane fetches the change graph
 * of the selection itself (`useGitChanges(instanceId, selection)`; no request while nothing is selected) and owns
 * the loading, error and "nothing changed" states, the warnings and the graph.
 */
export interface ChangesGraphProps {
  instanceId: string;
  selection: CommitSelection;
  /** Status of the repository (`is_repo` is true and `last_scan` is set here). */
  status: GitStatusOut;
}

const MODES: { id: GraphMode; label: string; hint: string }[] = [
  { id: "package", label: "By package", hint: "Changed packages; open one to see its changed entities" },
  { id: "entity", label: "By entity", hint: "Every changed entity, grouped by package" },
];

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const scanDate = (iso: string | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

/** Totals, the "dependencies from the last scan" banner and every warning of a result. */
function Header({ changes, status }: { changes: ChangesOut; status: GitStatusOut }) {
  const t = changes.totals;
  const warnings = mergedWarnings(changes, status);
  const scan = changes.last_scan;
  return (
    <div className="flex flex-col gap-1.5 border-b border-line px-3 py-2 text-xs">
      <p role="status" className="text-ink">
        <span className="font-medium">{rangeText(changes)}</span>: {plural(t.packages, "package", "packages")},{" "}
        {plural(t.entities, "entity", "entities")}, {plural(t.files, "file", "files")} changed
      </p>
      <p className="flex items-center gap-1.5 text-[11px] text-muted">
        <Info size={12} aria-hidden className="shrink-0" />
        {/* The view asks for a scan before it shows this pane (Changes/index.tsx), so a missing scan here only
            happens when the scan was deleted between the status and this request. */}
        {scan ? (
          <span>Dependencies are taken from the last scan, not from the selected commit. Last scan: {scanDate(scan.ended_at)}.</span>
        ) : (
          <span>No finished scan: dependencies cannot be shown, and changed entities are shown as ghosts.</span>
        )}
      </p>
      {(warnings.length > 0 || changes.truncated || !changes.complete) && (
        <ul aria-label="Warnings" className="flex flex-col gap-0.5 rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-[11px] text-amber-300">
          {warnings.map((w) => (
            <li key={w.code} data-code={w.code} className="flex items-start gap-1"><AlertTriangle size={12} className="mt-px shrink-0" aria-hidden /> {w.message}</li>
          ))}
          {changes.truncated && !warnings.some((w) => w.code.startsWith("too_many")) && (
            <li className="flex items-start gap-1"><AlertTriangle size={12} className="mt-px shrink-0" aria-hidden /> The result was truncated: not every change is shown.</li>
          )}
          {!changes.complete && !warnings.length && (
            <li className="flex items-start gap-1"><AlertTriangle size={12} className="mt-px shrink-0" aria-hidden /> The comparison is incomplete (part of the history is missing).</li>
          )}
        </ul>
      )}
    </div>
  );
}

interface BodyProps {
  changes: ChangesOut;
  status: GitStatusOut;
  mode: GraphMode;
  onMode: (m: GraphMode) => void;
  expanded: ReadonlySet<string>;
  setExpanded: (fn: (prev: ReadonlySet<string>) => ReadonlySet<string>) => void;
}

/** A result: header, then (unless nothing tracked changed) the graph with its toolbar and legend, and the list. */
function ChangesBody({ changes, status, mode, onMode, expanded, setExpanded }: BodyProps) {
  // Selection and focus belong to one result.
  const [sel, setSel] = useState<{ changes: ChangesOut; id: string } | null>(null);
  const selectedId = sel?.changes === changes ? sel.id : null;
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const openInExplorer = useOpenInExplorer();
  // The graph is fitted into view on a new result, a mode change and Expand / Collapse all; opening or closing
  // one package keeps the user's pan and zoom.
  const [fit, setFit] = useState({ changes, n: 0 });
  if (fit.changes !== changes) setFit({ changes, n: fit.n + 1 });
  const refit = () => setFit((f) => ({ ...f, n: f.n + 1 }));

  const model = useMemo(() => buildModel(changes, mode, expanded), [changes, mode, expanded]);
  const onSelect = useCallback((id: string | null) => setSel(id ? { changes, id } : null), [changes]);
  const onToggle = useCallback((pkg: string) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(pkg)) next.delete(pkg);
    else next.add(pkg);
    return next;
  }), [setExpanded]);
  const onFocus = (id: string) => {
    const ent = changes.entities.find((e) => e.id === id);
    if (ent && mode === "package" && !expanded.has(ent.package)) setExpanded((prev) => new Set(prev).add(ent.package));
    setSel({ changes, id });
    setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));
  };
  const expandable = changes.packages.filter(canExpand).map((p) => p.name);
  const allOpen = expandable.length > 0 && expandable.every((n) => expanded.has(n));

  if (changes.packages.length === 0) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <Header changes={changes} status={status} />
        <div role="status" className="flex flex-col gap-1 p-4 text-xs text-muted">
          <p className="text-sm text-ink">No tracked packages changed in this selection.</p>
          <OutsideNote changes={changes} />
        </div>
      </div>
    );
  }

  const btn = "rounded px-2 py-0.5";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <Header changes={changes} status={status} />
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-2 py-1 text-xs">
        <div role="group" aria-label="Graph view" className="flex items-center gap-1">
          {MODES.map((m) => (
            <button key={m.id} aria-pressed={mode === m.id} title={m.hint} onClick={() => { if (m.id !== mode) { onMode(m.id); refit(); } }}
              className={`${btn} ${mode === m.id ? "bg-accent/25 text-ink" : "text-muted hover:bg-line hover:text-ink"}`}>
              {m.label}
            </button>
          ))}
        </div>
        {mode === "package" && expandable.length > 0 && (
          <button onClick={() => { setExpanded(() => (allOpen ? new Set() : new Set(expandable))); refit(); }}
            className={`${btn} border border-line text-muted hover:bg-line hover:text-ink`}>
            {allOpen ? "Collapse all" : "Expand all"}
          </button>
        )}
        <span className="ml-auto text-[11px] text-muted">
          {plural(changes.package_edges.length, "package dependency", "package dependencies")},{" "}
          {plural(changes.entity_edges.length, "entity dependency", "entity dependencies")} between changed items
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <ChangesFlow model={model} mode={mode} selectedId={selectedId} onSelect={onSelect} onToggle={onToggle} onOpen={openInExplorer} focus={focus} fitKey={fit.n}
              label={`Changes graph of ${rangeText(changes)}`} />
          </div>
          <ChangesLegend mode={mode} />
        </div>
        <aside aria-label="Changed items" className="w-64 shrink-0 border-l border-line bg-panel">
          <ChangesList changes={changes} selectedId={selectedId} onFocus={onFocus} onOpen={openInExplorer} />
        </aside>
      </div>
    </div>
  );
}

/** Message for a failed change request: 422 = the selection cannot be compared, 409 = the repository went away. */
export function changesErrorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 422) return `This selection cannot be compared: ${e.detail}`;
  if (e instanceof ApiError && e.status === 409) return `The repository cannot be read: ${e.detail}`;
  return `Could not load the changes: ${errorText(e)}`;
}

export default function ChangesGraph({ instanceId, selection, status }: ChangesGraphProps) {
  const changes = useGitChanges(instanceId, selection);
  // View mode and open packages outlive a selection (the same package stays open on the next commit).
  const [mode, setMode] = useState<GraphMode>("package");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  if (selection.kind === "none") {
    return (
      <p className="p-4 text-sm text-muted">
        Select a commit in the history to see which packages and entities it changed. Shift-click a second commit to
        select a range.
      </p>
    );
  }
  if (changes.isLoading) return <p role="status" className="p-3 text-xs text-muted">Comparing…</p>;
  if (changes.error) return <p role="alert" className="p-3 text-xs text-red-400">{changesErrorText(changes.error)}</p>;
  if (!changes.data) return null;
  return (
    <ChangesBody changes={changes.data} status={status} mode={mode} onMode={setMode} expanded={expanded} setExpanded={setExpanded} />
  );
}
