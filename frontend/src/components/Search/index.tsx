import { useEffect, useState } from "react";
import { Crosshair, Eye, Plus, Search, X } from "lucide-react";
import type { AssetOut, DeprecatedFilter, ExtractionStatus, SearchFilters } from "../../api/inventoryTypes";
import { useAssetTypes, useInventorySearch, usePackages } from "../../hooks/useInventory";
import { selectionStore } from "../../stores/selectionStore";
import { AssetTypeIcon, ExtractionBadge } from "../PackageTree/assetIcon";
import { emptyFilters, isSearchActive, type SearchState } from "./searchState";

const PAGE_SIZE = 50;
const MAX_PAGE = 500; // backend MAX_LIMIT

const selectCls = "min-w-0 flex-1 rounded border border-control bg-surface px-1.5 py-1 text-xs text-ink focus:border-accent focus:outline-none";

export function SearchControls({
  instanceId, value, onChange,
}: { instanceId: string | null; value: SearchState; onChange: (v: SearchState) => void }) {
  const packages = usePackages(instanceId);
  const types = useAssetTypes(instanceId);
  const setF = (patch: Partial<SearchFilters>) => onChange({ ...value, filters: { ...value.filters, ...patch } });
  const dirty = JSON.stringify(value.filters) !== JSON.stringify(emptyFilters);
  return (
    <div className="flex flex-col gap-1.5 border-b border-line p-2">
      <div className="relative">
        <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
        <input
          type="search"
          aria-label="Search assets"
          placeholder="Search assets…"
          value={value.q}
          onChange={(e) => onChange({ ...value, q: e.target.value })}
          className="w-full rounded border border-control bg-surface py-1 pl-7 pr-7 text-sm placeholder:text-muted focus:border-accent focus:outline-none [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none"
        />
        {value.q && (
          <button aria-label="Clear search" onClick={() => onChange({ ...value, q: "" })} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted hover:text-ink">
            <X size={13} />
          </button>
        )}
      </div>
      <div className="flex gap-1.5">
        <select aria-label="Filter by package" className={selectCls} value={value.filters.package} onChange={(e) => setF({ package: e.target.value })}>
          <option value="">All packages</option>
          {packages.data?.items.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
        </select>
        <select aria-label="Filter by asset type" className={selectCls} value={value.filters.type} onChange={(e) => setF({ type: e.target.value })}>
          <option value="">All types</option>
          {types.data?.map((t) => <option key={t.asset_type} value={t.asset_type}>{t.asset_type} ({t.count})</option>)}
        </select>
      </div>
      <div className="flex gap-1.5">
        <select aria-label="Filter by deprecated" className={selectCls} value={value.filters.deprecated} onChange={(e) => setF({ deprecated: e.target.value as DeprecatedFilter })}>
          <option value="any">Deprecated: any</option>
          <option value="true">Deprecated only</option>
          <option value="false">Not deprecated</option>
        </select>
        <select aria-label="Filter by extraction status" className={selectCls} value={value.filters.extraction_status} onChange={(e) => setF({ extraction_status: e.target.value as "" | ExtractionStatus })}>
          <option value="">Any extraction</option>
          <option value="ok">Extraction ok</option>
          <option value="partial">Partial</option>
          <option value="error">Error</option>
        </select>
        {dirty && (
          <button aria-label="Reset filters" onClick={() => onChange({ ...value, filters: emptyFilters })} className="text-xs text-accent hover:underline">Reset</button>
        )}
      </div>
    </div>
  );
}

function ResultRow({ a, onReveal }: { a: AssetOut; onReveal: (a: AssetOut) => void }) {
  const btn = "rounded p-1 text-muted hover:bg-line hover:text-ink";
  return (
    <li className="group flex items-center gap-2 border-b border-line/50 px-2 py-1.5 hover:bg-line/40">
      <AssetTypeIcon type={a.asset_type} />
      <button className="min-w-0 flex-1 text-left" onClick={() => selectionStore.focusAsset(a.id)} title={`${a.qualified_name} — ${a.package_name}`}>
        <div className={`truncate text-sm ${a.deprecated ? "line-through text-muted" : ""}`}>{a.name}</div>
        <div className="truncate font-mono text-[11px] text-muted">{a.package_name} · {a.namespace_path || "(root)"}</div>
      </button>
      {a.extraction_status !== "ok" && <ExtractionBadge status={a.extraction_status} />}
      <span className="flex opacity-0 focus-within:opacity-100 group-hover:opacity-100">
        <button aria-label={`Open details for ${a.name}`} title="Open details" className={btn} onClick={() => selectionStore.focusAsset(a.id)}><Eye size={13} /></button>
        <button aria-label={`Reveal ${a.name} in tree`} title="Reveal in tree" className={btn} onClick={() => onReveal(a)}><Crosshair size={13} /></button>
        <button aria-label={`Add ${a.name} to graph`} title="Add to graph" className={btn} onClick={() => selectionStore.requestAddToGraph([a.id])}><Plus size={13} /></button>
      </span>
    </li>
  );
}

export function SearchResults({
  instanceId, value, ticket = "", onReveal,
}: { instanceId: string | null; value: SearchState; ticket?: string; onReveal: (a: AssetOut) => void }) {
  // `value` must already be debounced by the caller (this component mounts when typing starts).
  const debounced = value;
  const active = isSearchActive(debounced.q);
  const [limit, setLimit] = useState(PAGE_SIZE);
  // a new query starts again at the first page
  useEffect(() => setLimit(PAGE_SIZE), [debounced.q, debounced.filters, instanceId, ticket]);
  const { data, isFetching, error } = useInventorySearch(
    { q: debounced.q, instance_id: instanceId, filters: debounced.filters, ...(ticket.trim() ? { ticket: ticket.trim() } : {}), limit },
    active,
  );
  if (!active) return <div className="p-3 text-xs text-muted">Type at least 2 characters to search.</div>;
  if (error) return <div role="alert" className="p-3 text-xs text-red-400">Search failed: {(error as Error).message}</div>;
  if (!data) return <div className="p-3 text-xs text-muted">Searching…</div>;
  return (
    <div>
      <div className="px-2 py-1 text-[11px] text-muted" aria-live="polite">
        {data.total} result{data.total === 1 ? "" : "s"}{ticket ? ` with ${ticket.toUpperCase()}` : ""}{data.total > data.items.length ? ` (showing ${data.items.length})` : ""}{isFetching ? " · updating…" : ""}
      </div>
      {data.items.length === 0 ? (
        <div className="p-3 text-xs text-muted">No assets match.</div>
      ) : (
        <ul aria-label="Search results">{data.items.map((a) => <ResultRow key={a.id} a={a} onReveal={onReveal} />)}</ul>
      )}
      {data.total > data.items.length && limit < MAX_PAGE && (
        <button
          onClick={() => setLimit((l) => Math.min(MAX_PAGE, l + PAGE_SIZE))}
          disabled={isFetching}
          className="m-2 rounded border border-line px-2 py-1 text-xs hover:bg-line disabled:opacity-50"
        >
          Show more ({data.items.length} of {data.total})
        </button>
      )}
      {data.total > data.items.length && limit >= MAX_PAGE && (
        <div className="px-2 pb-2 text-[11px] text-muted">Showing the first {MAX_PAGE}. Narrow the search or add a filter to see the rest.</div>
      )}
    </div>
  );
}
