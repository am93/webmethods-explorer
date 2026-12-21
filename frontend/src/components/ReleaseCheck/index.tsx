import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Search } from "lucide-react";
import { ApiError } from "../../api/http";
import { inventoryApi } from "../../api/inventoryApi";
import { isMockRelease } from "../../api/releaseApi";
import type { ReleaseCheckOut } from "../../api/releaseTypes";
import { inventoryKeys } from "../../hooks/useInventory";
import { selectionStore, useSelection } from "../../stores/selectionStore";
import PoolEditor from "./PoolEditor";
import ReleaseGraph from "./ReleaseGraph";
import ResultList from "./ResultList";
import { poolPackageCount, summaryText } from "./findings";
import { normalizeTicket } from "./tickets";
import { usePool, useReleaseCheck } from "./useRelease";
import { viewStore } from "./viewStore";

/** Instance id used by `?mockRelease=1` when no instance is selected (the mock ignores it). */
const MOCK_IID = "inst-1";

type SubTab = "list" | "graph";
const SUB_TABS: { id: SubTab; label: string }[] = [{ id: "list", label: "List" }, { id: "graph", label: "Graph" }];

const errorText = (e: unknown) => (e instanceof ApiError ? e.detail : e instanceof Error ? e.message : String(e));

/** Select the entity in the explorer: details at once, then the tree expands to it once its path is known. */
function useOpenInExplorer() {
  const qc = useQueryClient();
  return (assetId: string) => {
    viewStore.set("explorer");
    selectionStore.focusAsset(assetId);
    void qc
      .fetchQuery({ queryKey: inventoryKeys.asset(assetId), queryFn: () => inventoryApi.asset(assetId) })
      .then((a) => selectionStore.requestReveal({
        assetId: a.id, packageName: a.package_name, namespacePath: a.namespace_path, assetType: a.asset_type,
      }))
      .catch(() => undefined); // unknown asset: it stays selected (details show the error)
  };
}

/**
 * Why a check without findings is still not a clean "no relation" (null = it is): nothing was compared, or the
 * warnings / pool tickets without assets mean part of the release could not be compared.
 */
function incompleteText(r: ReleaseCheckOut, emptyPoolTickets: number): string | null {
  if (r.summary.new_ticket_entities === 0) return `Nothing to compare: no entity carries ${r.ticket}`;
  if (r.pool.length === 0) return "Nothing to compare: the pool is empty";
  if (r.warnings.length > 0) return "No findings, but the check is incomplete (see warnings)";
  if (emptyPoolTickets > 0) {
    return `No findings, but ${emptyPoolTickets} pool ${emptyPoolTickets === 1 ? "ticket has" : "tickets have"} `
      + "no assets in this instance and could not be compared";
  }
  return null;
}

function Summary({ r, emptyPoolTickets }: { r: ReleaseCheckOut; emptyPoolTickets: number }) {
  // Green ("safe") only for a complete check: zero findings AND nothing that limited the comparison.
  const incomplete = r.summary.total === 0 ? incompleteText(r, emptyPoolTickets) : null;
  return (
    <div className="flex flex-col gap-1.5 border-b border-line px-3 py-2 text-xs">
      {r.summary.total === 0 && incomplete ? (
        <p role="status" className="flex items-center gap-1.5 font-medium text-amber-300">
          <AlertTriangle size={14} aria-hidden /> {incomplete}
        </p>
      ) : r.summary.total === 0 ? (
        <p role="status" className="flex items-center gap-1.5 font-medium text-emerald-400">
          <CheckCircle2 size={14} aria-hidden /> No relation to the release pool
        </p>
      ) : (
        <p role="status" className="font-medium text-ink">
          <span className="font-mono">{r.ticket}</span>: {summaryText(r)}
        </p>
      )}
      <p className="text-[11px] text-muted">
        {r.ticket} has {r.summary.new_ticket_entities} entities in {r.summary.new_ticket_packages} packages; compared with{" "}
        {r.pool.length} pool tickets.
      </p>
      <p className="text-[11px] text-muted">Based on change tickets found in node_comment and direct, resolved dependencies only.</p>
      {r.warnings.length > 0 && (
        <ul aria-label="Warnings" className="flex flex-col gap-0.5 rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-[11px] text-amber-300">
          {r.warnings.map((w) => (
            <li key={w} className="flex items-start gap-1"><AlertTriangle size={12} className="mt-px shrink-0" aria-hidden /> {w}</li>
          ))}
        </ul>
      )}
      {r.truncated && (
        <p role="alert" className="text-[11px] text-amber-300">
          The result was truncated: only the first {r.findings.length} findings are listed.
        </p>
      )}
    </div>
  );
}

/** The "Release check" view: a pool of reference tickets and a check of one new ticket against it. */
export default function ReleaseCheckView() {
  const storeInstance = useSelection((s) => s.instanceId);
  const instanceId = storeInstance ?? (isMockRelease() ? MOCK_IID : null);
  const pool = usePool(instanceId);
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  // The checked ticket belongs to an instance: another instance shows no (stale) result.
  const [submitted, setSubmitted] = useState<{ iid: string; ticket: string } | null>(null);
  const ticket = submitted && submitted.iid === instanceId ? submitted.ticket : null;
  const check = useReleaseCheck(instanceId, ticket);
  const [subTab, setSubTab] = useState<SubTab>("list");
  // The graph mounts on the first visit of its tab and then stays (hidden) like the list, keeping zoom and pan.
  const [graphSeen, setGraphSeen] = useState(false);
  if (subTab === "graph" && !graphSeen) setGraphSeen(true);
  const tabRefs = useRef<Partial<Record<SubTab, HTMLButtonElement | null>>>({});
  // Selected package: the list filters/highlights by it; the graph marks its node (shared by both tabs).
  const [selected, setSelected] = useState<{ iid: string | null; ticket: string | null; pkg: string } | null>(null);
  const selectedPackage = selected && selected.iid === instanceId && selected.ticket === ticket ? selected.pkg : null;
  const onSelectPackage = (pkg: string | null) => setSelected(pkg ? { iid: instanceId, ticket, pkg } : null);
  const openInExplorer = useOpenInExplorer();

  const poolTickets = pool.data?.tickets ?? [];
  const result = check.data;
  // Was the result computed on the current pool? (The backend compares a new ticket that is in the pool with the
  // rest of the pool, so its `pool` lacks that ticket.) A distinct package total is only known from such a result.
  const current = poolTickets.map((p) => p.ticket).filter((t) => t !== result?.ticket);
  const samePool = !!result && result.pool.length === current.length && result.pool.every((t) => current.includes(t));
  const packageCount = result && samePool ? poolPackageCount(result) : null;
  // Pool tickets of the result without any asset here: they were not really compared.
  const emptyPoolTickets = result
    ? poolTickets.filter((p) => p.asset_count === 0 && result.pool.includes(p.ticket)).length : 0;
  // An old result stays on screen while it is re-checked: it is dimmed and marked, never shown as current.
  const refetching = check.isFetching && !check.isLoading;
  const stale = !!result && (refetching || (pool.isSuccess && !samePool));

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!instanceId) return;
    if (!input.trim()) {
      setInputError("Enter a ticket number, e.g. XYZ-1234");
      return;
    }
    const t = normalizeTicket(input);
    if (!t) {
      setInputError(`"${input.trim()}" is not a ticket like XYZ-1234`);
      return;
    }
    setInputError(null);
    setInput(t);
    if (submitted?.iid === instanceId && submitted.ticket === t) void check.refetch();
    else setSubmitted({ iid: instanceId, ticket: t });
  };

  if (!instanceId) {
    return <div className="p-4 text-sm text-muted">Select an instance in the explorer first.</div>;
  }

  // Sub-tabs "List | Graph": arrow keys / Home / End move and activate (roving tabindex, like the header ViewToggle).
  const onTabKeyDown = (e: KeyboardEvent) => {
    const i = SUB_TABS.findIndex((t) => t.id === subTab);
    const n = SUB_TABS.length;
    const next = e.key === "ArrowRight" ? (i + 1) % n
      : e.key === "ArrowLeft" ? (i - 1 + n) % n
        : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    setSubTab(SUB_TABS[next].id);
    tabRefs.current[SUB_TABS[next].id]?.focus();
  };
  const tab = ({ id, label }: { id: SubTab; label: string }) => (
    <button
      key={id}
      ref={(el) => { tabRefs.current[id] = el; }}
      id={`release-tab-${id}`}
      role="tab"
      aria-selected={subTab === id}
      aria-controls={`release-panel-${id}`}
      tabIndex={subTab === id ? 0 : -1}
      onClick={() => setSubTab(id)}
      className={`rounded px-2 py-0.5 ${subTab === id ? "bg-accent/25 text-ink" : "text-muted hover:bg-line hover:text-ink"}`}
    >
      {label}
    </button>
  );

  let body;
  if (!ticket) {
    body = <p className="p-3 text-xs text-muted">Enter a new ticket and choose Check to compare it with the pool.</p>;
  } else if (check.isLoading) {
    body = <p role="status" className="p-3 text-xs text-muted">Checking {ticket}…</p>;
  } else if (check.error) {
    body = <p role="alert" className="p-3 text-xs text-red-400">Check failed: {errorText(check.error)}</p>;
  } else if (result) {
    body = (
      <>
        <p role="status" aria-live="polite" className={stale ? "border-b border-line px-3 py-1 text-[11px] text-amber-300" : "sr-only"}>
          {stale ? (refetching ? "Re-checking against the updated pool…" : "The pool changed since this check; choose Check to update it.") : ""}
        </p>
        <div aria-busy={refetching || undefined} data-stale={stale || undefined} className={`flex min-h-0 flex-1 flex-col ${stale ? "opacity-50" : ""}`}>
        <Summary r={result} emptyPoolTickets={emptyPoolTickets} />
        {result.findings.length > 0 && (
          <>
            <div role="tablist" aria-label="Result view" onKeyDown={onTabKeyDown} className="flex items-center gap-1 border-b border-line px-2 py-1 text-xs">
              {SUB_TABS.map(tab)}
            </div>
            <div id="release-panel-list" role="tabpanel" aria-labelledby="release-tab-list" hidden={subTab !== "list"} className="min-h-0 flex-1 overflow-hidden">
              <ResultList findings={result.findings} selectedPackage={selectedPackage} onSelectPackage={onSelectPackage} onOpen={openInExplorer} />
            </div>
            <div id="release-panel-graph" role="tabpanel" aria-labelledby="release-tab-graph" hidden={subTab !== "graph"} className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {graphSeen && <ReleaseGraph result={result} selectedPackage={selectedPackage} onSelectPackage={onSelectPackage} />}
            </div>
          </>
        )}
        {result.findings.length === 0 && (
          // No findings: no list, but the graph still shows the (all grayed-out) pool, or says the pool has no packages.
          <div role="region" aria-label="Pool packages" className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ReleaseGraph result={result} selectedPackage={selectedPackage} onSelectPackage={onSelectPackage} />
          </div>
        )}
        </div>
      </>
    );
  }

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-80 shrink-0 flex-col gap-3 overflow-auto border-r border-line bg-panel p-3">
        <PoolEditor
          key={instanceId}
          instanceId={instanceId}
          pool={pool.data}
          loading={pool.isLoading}
          error={pool.error}
          packageCount={packageCount}
        />
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
          <label htmlFor="release-new-ticket" className="text-xs text-muted">New ticket</label>
          <input
            id="release-new-ticket"
            type="text"
            placeholder="XYZ-1234"
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            value={input}
            aria-invalid={!!inputError}
            aria-describedby={inputError ? "release-new-ticket-error" : undefined}
            onChange={(e) => setInput(e.target.value)}
            className="w-40 rounded border border-control bg-surface px-2 py-0.5 font-mono text-xs uppercase placeholder:normal-case placeholder:text-muted focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            disabled={!poolTickets.length}
            title={poolTickets.length ? "Compare the new ticket with the pool" : "Add tickets to the pool first"}
            className="flex items-center gap-1 rounded border border-line px-2 py-0.5 text-xs hover:bg-line disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <Search size={12} aria-hidden /> Check
          </button>
          {inputError && <span id="release-new-ticket-error" role="alert" className="text-[11px] text-amber-300">{inputError}</span>}
        </form>
        {pool.isSuccess && !poolTickets.length ? (
          <p className="p-3 text-xs text-muted">Add tickets to the pool first.</p>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">{body}</div>
        )}
      </main>
    </div>
  );
}
