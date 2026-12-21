import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { X, ArrowDown, ArrowUp, ChevronRight, Copy, Eye, Folder, FolderOpen, Layers, Loader2, Package, Plus, AlertTriangle } from "lucide-react";
import { inventoryApi } from "../../api/inventoryApi";
import type { AssetOut } from "../../api/inventoryTypes";
import { inventoryKeys, useInstances, usePackages } from "../../hooks/useInventory";
import { addPackageToGraph, addTicketEntitiesToGraph, addTicketToGraph } from "./addPackage";
import {
  SORT_LABEL, STATUS_LABEL, defaultPackageView, filterSortPackages,
  type PackageViewState, type SortKey, type StatusFilter,
} from "./packageView";
import { selectionStore, useSelection } from "../../stores/selectionStore";
import { SearchControls, SearchResults } from "../Search";
import TicketFilter from "../Search/TicketFilter";
import { emptySearch, useDebouncedValue, type SearchState } from "../Search/searchState";
import { ticketOf, ticketSeed } from "../../stores/graphSeeds";
import { dialogStore } from "../Instances/dialogStore";
import ScanChip from "../Scans/ScanChip";
import { AssetTypeIcon } from "./assetIcon";
import {
  applyClick, flattenTree, revealChain, type ChildState, type ExpandedMap, type Row,
} from "./treeModel";

export const ROW_HEIGHT = 26;
const OVERSCAN = 12;
const ADD_INSTANCE = "__add_instance__";
const FALLBACK_VIEWPORT = 600;

interface MenuState {
  x: number;
  y: number;
  assetIds: string[];
  /** Set when the menu belongs to a package row (adds the whole package). */
  pkg?: string;
}

function scanIndicator(row: Row) {
  const p = row.pkgInfo;
  if (!p) return null;
  if (!p.last_scanned_at) return { cls: "bg-muted/50", label: "Never scanned" };
  if (p.coverage.assets_with_dependency_errors > 0)
    return { cls: "bg-amber-400", label: `Dependency coverage ${(p.coverage.ratio * 100).toFixed(0)}% (${p.coverage.assets_with_dependency_errors} assets with errors)` };
  return { cls: "bg-emerald-400", label: `Scanned ${p.last_scanned_at}` };
}

/** `ticket`: trimmed Ticket filter ("" = none); only packages / entities with that ticket are listed. */
function PackageTree({ instanceId, ticket }: { instanceId: string; ticket: string }) {
  const qc = useQueryClient();
  const packages = usePackages(instanceId, ticket);
  const selected = useSelection((s) => s.selectedAssetIds);
  const anchor = useSelection((s) => s.anchorAssetId);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const [expanded, setExpanded] = useState<ExpandedMap>({});
  const [groupByType, setGroupByType] = useState(false);
  const [view, setView] = useState<PackageViewState>(defaultPackageView);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [entitiesBusy, setEntitiesBusy] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const groupRef = useRef(groupByType);
  groupRef.current = groupByType;

  // Lazy per-level loading: one query per expanded server-level row.
  const serverEntries = Object.entries(expanded).filter(([, m]) => !m.local);
  const levelQueries = useQueries({
    queries: serverEntries.map(([, m]) => ({
      queryKey: inventoryKeys.tree(instanceId, m.pkg, m.path, ticket),
      queryFn: () => inventoryApi.packageTree(instanceId, m.pkg, m.path, ticket || undefined),
    })),
  });
  const children: Record<string, ChildState> = {};
  serverEntries.forEach(([id], i) => {
    const q = levelQueries[i];
    children[id] = { nodes: q.data?.nodes, loading: q.isLoading, error: q.error ? (q.error as Error).message : undefined };
  });

  const allPackages = useMemo(() => packages.data?.items ?? [], [packages.data]);
  const shownPackages = useMemo(() => filterSortPackages(allPackages, view), [allPackages, view]);
  const rows = flattenTree(shownPackages, expanded, children, groupByType);
  const assetOrder = rows.filter((r) => r.kind === "asset").map((r) => r.assetId!);
  const focusIndex = Math.max(0, rows.findIndex((r) => r.id === focusedId));

  const toggle = useCallback((row: Row, force?: boolean) => {
    setExpanded((cur) => {
      const open = force ?? !cur[row.id];
      if (!open) {
        const rest = { ...cur };
        delete rest[row.id];
        return rest;
      }
      return { ...cur, [row.id]: { pkg: row.pkg, path: row.path, local: row.local } };
    });
  }, []);

  // Reveal requests from search results.
  useEffect(() => {
    let handled = 0;
    const run = () => {
      const r = selectionStore.getState().revealRequest;
      if (!r || r.nonce === handled) return;
      handled = r.nonce;
      const chain = revealChain(r.packageName, r.namespacePath, r.assetType, r.assetId, groupRef.current);
      setExpanded((cur) => ({ ...cur, ...chain.expand }));
      revealFocus.current = true;
      setFocusedId(chain.assetRowId);
      selectionStore.focusAsset(r.assetId);
    };
    run();
    const unsubscribe = selectionStore.subscribe(run);
    return () => void unsubscribe();
  }, []);

  // Scroll the focused row into view ONLY after keyboard navigation or a reveal request. It must not
  // run on every render: that snapped the list back to the clicked row whenever the user scrolled away
  // (jerky scrolling, and a package that was expanded could not be scrolled past).
  const [viewportH, setViewportH] = useState(FALLBACK_VIEWPORT);
  const hasRows = rows.length > 0;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () => setViewportH(el.clientHeight || FALLBACK_VIEWPORT);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasRows]);

  const revealFocus = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (!revealFocus.current || !el || !focusedId) return;
    const idx = rows.findIndex((r) => r.id === focusedId);
    if (idx < 0) return; // row not rendered yet (children still loading): retry when rows change
    revealFocus.current = false;
    const top = idx * ROW_HEIGHT;
    const h = el.clientHeight || FALLBACK_VIEWPORT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT > el.scrollTop + h) el.scrollTop = top + ROW_HEIGHT - h;
  }, [focusedId, rows.length]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const esc = (e: globalThis.KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("click", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", esc);
    };
  }, [menu]);

  const selectAsset = (row: Row, mods: { ctrl: boolean; shift: boolean }) => {
    const next = applyClick({ selected, anchor }, assetOrder, row.assetId!, mods);
    selectionStore.setSelected(next.selected, next.anchor);
    if (!mods.ctrl && !mods.shift) selectionStore.setActive(row.assetId!);
    else if (next.selected.length) selectionStore.setActive(row.assetId!);
  };

  const activate = (row: Row, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    setFocusedId(row.id);
    if (row.kind === "asset") selectAsset(row, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
    else {
      if (row.kind === "package") selectionStore.setActivePackage(row.pkg);
      toggle(row);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!rows.length) return;
    const cur = rows[focusIndex];
    const move = (i: number) => {
      const row = rows[Math.min(rows.length - 1, Math.max(0, i))];
      revealFocus.current = true;
      setFocusedId(row.id);
      if (e.shiftKey && row.kind === "asset") selectAsset(row, { ctrl: false, shift: true });
    };
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); move(focusIndex + 1); break;
      case "ArrowUp": e.preventDefault(); move(focusIndex - 1); break;
      case "Home": e.preventDefault(); move(0); break;
      case "End": e.preventDefault(); move(rows.length - 1); break;
      case "ArrowRight":
        e.preventDefault();
        if (cur.hasChildren && !cur.expanded) toggle(cur, true);
        else if (cur.expanded) move(focusIndex + 1);
        break;
      case "ArrowLeft":
        e.preventDefault();
        if (cur.expanded) toggle(cur, false);
        else if (cur.parentId) setFocusedId(cur.parentId);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        if (cur.kind === "asset") selectAsset(cur, { ctrl: e.ctrlKey || e.metaKey, shift: false });
        else {
          if (cur.kind === "package") selectionStore.setActivePackage(cur.pkg);
          toggle(cur);
        }
        break;
      case "a":
        if (e.ctrlKey || e.metaKey) { e.preventDefault(); selectionStore.setSelected(assetOrder); }
        break;
      case "ContextMenu":
        if (cur.kind === "asset") { e.preventDefault(); openMenu(cur, 8, 8); }
        break;
    }
  };

  const openMenu = (row: Row, x: number, y: number) => {
    let ids = selected;
    if (!selectedSet.has(row.assetId!)) {
      ids = [row.assetId!];
      selectionStore.setSelected(ids, row.assetId!);
    }
    setMenu({ x, y, assetIds: ids });
  };
  const addWholePackage = (pkg: string) => {
    setMenu(null);
    setNotice(addPackageToGraph(pkg));
  };
  const onContextMenu = (e: MouseEvent, row: Row) => {
    if (row.kind === "package") {
      e.preventDefault();
      setFocusedId(row.id);
      setMenu({ x: e.clientX, y: e.clientY, assetIds: [], pkg: row.pkg });
      return;
    }
    if (row.kind !== "asset") return;
    e.preventDefault();
    setFocusedId(row.id);
    openMenu(row, e.clientX, e.clientY);
  };

  const copyNames = async (ids: string[]) => {
    const assets = await Promise.all(ids.map((id) => qc.fetchQuery({ queryKey: inventoryKeys.asset(id), queryFn: () => inventoryApi.asset(id) })));
    await navigator.clipboard?.writeText(assets.map((a) => a.qualified_name).join("\n"));
  };

  // Hand-rolled windowing.
  const viewport = viewportH;
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + OVERSCAN);

  if (packages.isLoading) return <div className="p-3 text-xs text-muted">Loading packages…</div>;
  if (packages.error) return <div role="alert" className="p-3 text-xs text-red-400">Failed to load packages: {(packages.error as Error).message}</div>;
  const ticketLabel = ticket ? ticketOf(ticketSeed(ticket)) : "";
  if (!allPackages.length && ticket) {
    return (
      <div className="p-3 text-xs text-muted">
        No packages with ticket <span className="font-mono">{ticketLabel}</span>.{" "}
        <button className="text-accent underline" onClick={() => selectionStore.setTicketFilter("")}>Clear ticket</button>
      </div>
    );
  }
  if (!allPackages.length) return <div className="p-3 text-xs text-muted">No packages found. Run a scan to populate the inventory.</div>;
  const filtered = shownPackages.length !== allPackages.length;
  const countText = `${filtered ? `${shownPackages.length} of ${allPackages.length}` : allPackages.length} package${!filtered && allPackages.length === 1 ? "" : "s"}${ticket ? ` with ${ticketLabel}` : ""}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-line px-2 py-1 text-[11px] text-muted">
        <span className="min-w-0 truncate">{selected.length ? `${selected.length} selected` : countText}</span>
        <button
          aria-pressed={groupByType}
          onClick={() => setGroupByType((v) => !v)}
          title="Group assets by type within each folder"
          className={`flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-line hover:text-ink ${groupByType ? "bg-line text-ink" : ""}`}
        >
          <Layers size={12} /> Group by type
        </button>
      </div>
      {ticket && (
        <div className="border-b border-line px-2 py-1">
          <button
            onClick={() => setNotice(addTicketToGraph(ticket))}
            title={`Put every package with ${ticketLabel} on the graph; only its entities with ${ticketLabel} count as references`}
            className="flex w-full items-center justify-center gap-1 rounded border border-accent/60 bg-accent/20 px-2 py-0.5 text-xs text-ink hover:bg-accent/25"
          >
            <Plus size={12} aria-hidden /> Add all packages with this ticket to graph
          </button>
          <button
            disabled={entitiesBusy}
            onClick={() => {
              setEntitiesBusy(true);
              void addTicketEntitiesToGraph(instanceId, ticket)
                .then(setNotice)
                .finally(() => setEntitiesBusy(false));
            }}
            title={`Put every entity with ${ticketLabel} on the graph at entity level (By asset view)`}
            className="mt-1 flex w-full items-center justify-center gap-1 rounded border border-accent/60 bg-accent/20 px-2 py-0.5 text-xs text-ink hover:bg-accent/25 disabled:cursor-wait disabled:opacity-60"
          >
            <Plus size={12} aria-hidden /> Add all entities with this ticket to graph
          </button>
        </div>
      )}
      <div className="flex flex-col gap-1 border-b border-line px-2 py-1.5">
        <div className="relative">
          <input
            type="text"
            aria-label="Filter packages"
            placeholder="Filter packages…"
            value={view.text}
            onChange={(e) => setView((v) => ({ ...v, text: e.target.value }))}
            className="w-full rounded border border-control bg-surface py-0.5 pl-2 pr-6 text-xs placeholder:text-muted focus:border-accent focus:outline-none"
          />
          {view.text && (
            <button aria-label="Clear package filter" onClick={() => setView((v) => ({ ...v, text: "" }))} className="absolute right-1 top-1/2 -translate-y-1/2 text-muted hover:text-ink">
              <X size={12} />
            </button>
          )}
        </div>
        <div className="flex gap-1">
          <select aria-label="Sort packages by" value={view.sort} onChange={(e) => setView((v) => ({ ...v, sort: e.target.value as SortKey }))} className="min-w-0 flex-1 rounded border border-control bg-surface px-1 py-0.5 text-xs focus:border-accent focus:outline-none">
            {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => <option key={k} value={k}>Sort: {SORT_LABEL[k]}</option>)}
          </select>
          <button
            aria-label={view.dir === "asc" ? "Ascending (click for descending)" : "Descending (click for ascending)"}
            title={view.dir === "asc" ? "Ascending" : "Descending"}
            onClick={() => setView((v) => ({ ...v, dir: v.dir === "asc" ? "desc" : "asc" }))}
            className="rounded border border-line bg-surface px-1.5 text-xs hover:bg-line"
          >
            {view.dir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
          </button>
          <select aria-label="Filter packages by status" value={view.status} onChange={(e) => setView((v) => ({ ...v, status: e.target.value as StatusFilter }))} className="min-w-0 flex-1 rounded border border-control bg-surface px-1 py-0.5 text-xs focus:border-accent focus:outline-none">
            {(Object.keys(STATUS_LABEL) as StatusFilter[]).map((k) => <option key={k} value={k}>{STATUS_LABEL[k]}</option>)}
          </select>
        </div>
      </div>
      {!rows.length && (
        <div className="p-3 text-xs text-muted">
          No packages match the filter.{" "}
          <button className="text-accent underline" onClick={() => setView(defaultPackageView)}>Reset</button>
        </div>
      )}
      <div
        ref={scroller}
        role="tree"
        aria-label="Packages"
        aria-multiselectable="true"
        aria-activedescendant={focusedId ? `tree-${focusedId}` : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onFocus={() => !focusedId && setFocusedId(rows[0]?.id ?? null)}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className={`min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${rows.length ? "" : "hidden"}`}
      >
        <div style={{ height: rows.length * ROW_HEIGHT, position: "relative" }}>
          {rows.slice(start, end).map((row, i) => {
            const idx = start + i;
            const isSel = row.assetId ? selectedSet.has(row.assetId) : false;
            const ind = scanIndicator(row);
            return (
              <div
                key={row.id}
                id={`tree-${row.id}`}
                role="treeitem"
                aria-level={row.depth + 1}
                aria-expanded={row.hasChildren ? row.expanded : undefined}
                aria-selected={row.kind === "asset" ? isSel : undefined}
                onClick={(e) => activate(row, e)}
                onDoubleClick={() => row.kind === "asset" && selectionStore.requestAddToGraph([row.assetId!])}
                onContextMenu={(e) => onContextMenu(e, row)}
                style={{ position: "absolute", top: idx * ROW_HEIGHT, height: ROW_HEIGHT, left: 0, right: 0, paddingLeft: 6 + row.depth * 14 }}
                className={`flex cursor-default select-none items-center gap-1.5 whitespace-nowrap pr-2 text-[13px] ${
                  isSel ? "bg-accent/20 text-ink" : "hover:bg-line/50"
                } ${row.id === focusedId ? "outline outline-2 -outline-offset-2 outline-accent" : ""}`}
              >
                <span className="flex w-3 shrink-0 justify-center text-muted">
                  {row.hasChildren && <ChevronRight size={12} className={`transition-transform ${row.expanded ? "rotate-90" : ""}`} />}
                </span>
                {row.kind === "package" && <Package size={14} className="shrink-0 text-accent" aria-hidden />}
                {row.kind === "folder" && (row.expanded ? <FolderOpen size={14} className="shrink-0 text-muted" aria-hidden /> : <Folder size={14} className="shrink-0 text-muted" aria-hidden />)}
                {row.kind === "group" && <AssetTypeIcon type={row.assetType} />}
                {row.kind === "asset" && <AssetTypeIcon type={row.assetType} />}
                <span className="truncate" title={row.label}>{row.label}</span>
                {row.kind !== "asset" && row.childCount !== undefined && <span className="text-[11px] text-muted">{row.childCount}</span>}
                {row.loading && <Loader2 size={12} className="animate-spin text-muted" aria-label="Loading" />}
                {row.error && <span title={row.error} className="text-red-400"><AlertTriangle size={12} aria-label={`Error: ${row.error}`} /></span>}
                {ind && <span role="img" aria-label={ind.label} title={ind.label} className={`ml-auto h-2 w-2 shrink-0 rounded-full ${ind.cls}`} />}
                {row.pkgInfo && row.pkgInfo.enabled === false && <span className="text-[10px] uppercase text-muted">disabled</span>}
              </div>
            );
          })}
        </div>
      </div>
      {notice && (
        <div role="status" className="border-t border-line px-3 py-1.5 text-xs text-muted">
          {notice} <button className="underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}
      {menu && (
        <div
          role="menu"
          aria-label="Asset actions"
          style={{ position: "fixed", left: menu.x, top: menu.y }}
          className="z-30 min-w-44 rounded-md border border-line bg-panel py-1 text-sm shadow-xl"
        >
          {menu.pkg && (
            <MenuItem icon={<Plus size={13} />} label="Add package to graph" onSelect={() => addWholePackage(menu.pkg!)} />
          )}
          {!menu.pkg && <MenuItem icon={<Plus size={13} />} label={menu.assetIds.length > 1 ? `Add ${menu.assetIds.length} to graph` : "Add to graph"} onSelect={() => selectionStore.requestAddToGraph(menu.assetIds)} />}
          {!menu.pkg && <MenuItem icon={<Eye size={13} />} label="Show details" onSelect={() => selectionStore.setActive(menu.assetIds[menu.assetIds.length - 1])} />}
          {!menu.pkg && <MenuItem icon={<Copy size={13} />} label="Copy qualified name" onSelect={() => void copyNames(menu.assetIds)} />}
        </div>
      )}
    </div>
  );
}

function MenuItem({ icon, label, onSelect }: { icon: React.ReactNode; label: string; onSelect: () => void }) {
  return (
    <button role="menuitem" onClick={onSelect} className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-line">
      <span className="text-muted">{icon}</span>{label}
    </button>
  );
}

export default function PackageBrowser() {
  const instances = useInstances();
  const storeInstance = useSelection((s) => s.instanceId);
  const [search, setSearch] = useState<SearchState>(emptySearch);
  const list = instances.data;
  const debouncedSearch = useDebouncedValue(search);
  const ticket = useDebouncedValue(useSelection((s) => s.ticketFilter)).trim().toUpperCase();
  const searching = search.q.length > 0;
  const instanceId = storeInstance && list?.some((i) => i.id === storeInstance) ? storeInstance : (list?.[0]?.id ?? null);

  useEffect(() => {
    if (instanceId !== storeInstance) selectionStore.setInstance(instanceId);
  }, [instanceId, storeInstance]);

  // A package/type filter from one instance is meaningless (and invisible) in another one.
  useEffect(() => setSearch(emptySearch), [instanceId]);

  const onReveal = (a: AssetOut) => {
    setSearch((s) => ({ ...s, q: "" }));
    selectionStore.requestReveal({
      assetId: a.id, packageName: a.package_name, namespacePath: a.namespace_path, assetType: a.asset_type,
    });
  };

  if (instances.isLoading) return <div className="p-3 text-xs text-muted">Loading instances…</div>;
  if (instances.error) return <div role="alert" className="p-3 text-xs text-red-400">Failed to load instances: {(instances.error as Error).message}</div>;
  if (!list?.length) {
    return (
      <div className="flex flex-col items-start gap-3 p-4 text-sm text-muted">
        <p>No packages folder configured. Add an instance to begin.</p>
        <button
          onClick={() => dialogStore.open("instances", { add: true })}
          className="flex items-center gap-1.5 rounded border border-accent/60 bg-accent/20 px-3 py-1.5 text-xs text-ink hover:bg-accent/25"
        >
          <Plus size={13} /> Add instance…
        </button>
        <p className="text-xs">You can also try the offline demo by choosing "Demo (fixture) source" in the form.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-line p-2">
        <select
          aria-label="Packages folder instance"
          value={instanceId ?? ""}
          onChange={(e) => {
            if (e.target.value === ADD_INSTANCE) dialogStore.open("instances", { add: true });
            else selectionStore.setInstance(e.target.value);
          }}
          className="w-full rounded border border-control bg-surface px-1.5 py-1 text-sm focus:border-accent focus:outline-none"
        >
          {list.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          <option value={ADD_INSTANCE}>Add instance…</option>
        </select>
        {instanceId && <div className="mt-1.5"><ScanChip instanceId={instanceId} /></div>}
      </div>
      <SearchControls instanceId={instanceId} value={search} onChange={setSearch} />
      <TicketFilter />
      {searching && (
        <div className="min-h-0 flex-1 overflow-auto">
          <SearchResults instanceId={instanceId} value={debouncedSearch} ticket={ticket} onReveal={onReveal} />
        </div>
      )}
      {instanceId && (
        <div className={searching ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
          <PackageTree key={instanceId} instanceId={instanceId} ticket={ticket} />
        </div>
      )}
    </div>
  );
}
