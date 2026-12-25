import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { fetchGraph, isMockMode } from "../api/graphApi";
import type { GraphDirection, GraphFilters, GraphNode, GraphRequest, GraphResponse } from "../api/graphTypes";
import {
  EXPAND_ALL_LIMIT, buildRequest, graphReducer, initialGraphState, pkgName, relatedEntries, relatedEntriesForToggle,
} from "../stores/graphStore";
import { scanStore, useScanTick } from "../stores/scanStore";
import { mockGraph } from "../components/DependencyGraph/mock";
import { withStructuralEdges } from "../components/DependencyGraph/structure";
import { layoutGraph, type LayoutDirection, type Size } from "../components/DependencyGraph/layout";
import { simpleGraphLayout } from "../components/DependencyGraph/simpleLayout";
import { ELK_MAX_EDGES, ELK_MAX_NODES } from "../components/Changes/ChangesGraph/layout";

export interface UseGraphOptions {
  instanceId?: string;
  selection: string[];
  mock?: boolean;
  /** Reference packages besides the `pkg:` seeds (the packages of `ticket:` seeds). */
  extraReferences?: string[];
}

/**
 * Entity-level seeds of a selection (anything that is not a `pkg:` / `ticket:` seed, `asset:` prefix dropped, as in
 * `buildRequest`). Empty for a package-level selection, so the package view never marks entities.
 */
export function referenceAssetIds(selection: string[]): Set<string> {
  return new Set(selection.filter((s) => !s.startsWith("pkg:") && !s.startsWith("ticket:")).map((s) => s.replace(/^asset:/, "")));
}

/** A response without the assets of the hidden packages, and without their edges. */
function withoutHidden(r: GraphResponse, hidden: Set<string>): GraphResponse {
  const gone = new Set(r.nodes.filter((n) => n.kind === "asset" && hidden.has(n.package)).map((n) => n.id));
  return { ...r, nodes: r.nodes.filter((n) => !gone.has(n.id)), edges: r.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target)) };
}

export function useGraph({ instanceId, selection, mock, extraReferences }: UseGraphOptions) {
  const useMock = mock ?? isMockMode();
  const [state, dispatch] = useReducer(graphReducer, initialGraphState);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [layoutDir, setLayoutDir] = useState<LayoutDirection>("RIGHT");
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [layoutTick, setLayoutTick] = useState(0);
  // Set while the graph is shown in the simple grid: too large for ELK, or ELK failed.
  const [fallback, setFallback] = useState<"big" | "failed" | null>(null);
  // Sizes the user set (drag handles or "Resize to text"); the layout leaves room for them.
  const sizesRef = useRef<Record<string, Size>>({});
  const [resetTick, setResetTick] = useState(0);
  // Key of the query whose response REPLACED the graph. Set only when that response is applied, so an
  // aborted replace request is retried as a replace (not downgraded to a merge by the next request).
  const appliedReplaceKey = useRef<string | null>(null);
  const ready = useMock || !!instanceId;
  const scanTick = useScanTick(instanceId);
  const appliedScanTick = useRef(scanTick);
  // Neighbour expansions are only merged into the graph (not part of the primary request): replayed after a scan.
  const neighbors = useRef(new Map<string, { nodeId: string; overrides: Partial<GraphRequest> }>());
  // Packages hidden with "Hide all assets": replayed expansions must not bring their assets back.
  const hidden = useRef(new Set<string>());
  // True while the last change came from a scan refetch: the view must then not be re-fitted.
  const keepViewRef = useRef(false);

  const run = useCallback(
    async (req: GraphRequest, signal?: AbortSignal): Promise<GraphResponse> =>
      useMock ? mockGraph(req) : fetchGraph(req, signal),
    [useMock],
  );

  const selKey = selection.join("|");
  const replaceKey = JSON.stringify([instanceId, selKey, state.direction, state.depth, state.filters, state.related, resetTick]);
  const expandedKey = state.expandedPackages.join("|");
  // An "Expand" answer for another instance or graph is dropped. expandNeighbors compares replaceKey; expandRelated
  // leaves `related` out: it changes it itself, and overlapping calls must both apply.
  const graphKey = JSON.stringify([instanceId, selKey, state.direction, state.depth, state.filters, resetTick]);
  const latest = useRef({ graphKey, replaceKey });
  latest.current = { graphKey, replaceKey };

  // Primary lazy load: replaces the graph when the query changes or a scan finished, merges when only expansion changed.
  useEffect(() => {
    if (!ready) return;
    const ctrl = new AbortController();
    const replace = appliedReplaceKey.current !== replaceKey;
    const refresh = appliedScanTick.current !== scanTick;
    const req = buildRequest(instanceId ?? "mock", selKey ? selKey.split("|") : [], state);
    setLoading(true);
    setError(null);
    const load = async () => {
      const responses = [await run(req, ctrl.signal)];
      if (refresh && !replace) {
        const done = new Set<object>();
        // shortcut: an expansion whose seed node was collapsed away is not replayed, so its neighbours drop on refresh.
        let todo = [...neighbors.current.values()].filter((n) => state.nodes[n.nodeId]);
        // Again until nothing new: expansions can resolve while this refresh is in flight.
        while (todo.length) {
          todo.forEach((n) => done.add(n));
          const replayed = await Promise.all(todo.map((n) => run(buildRequest(instanceId ?? "mock", [], state, n.overrides), ctrl.signal)));
          responses.push(...replayed.map((r) => withoutHidden(r, hidden.current)));
          todo = [...neighbors.current.values()].filter((n) => !done.has(n));
        }
      }
      if (ctrl.signal.aborted) return;
      if (replace) {
        appliedReplaceKey.current = replaceKey;
        neighbors.current.clear();
        hidden.current.clear();
      }
      appliedScanTick.current = scanTick;
      keepViewRef.current = refresh && !replace;
      const response = {
        ...responses[0],
        nodes: responses.flatMap((r) => r.nodes),
        edges: responses.flatMap((r) => r.edges),
        truncated: responses.some((r) => r.truncated),
      };
      dispatch({ type: replace || refresh ? "replace" : "merge", response });
    };
    load()
      .catch((e: unknown) => { if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [ready, replaceKey, expandedKey, scanTick, run]);

  const nodes = useMemo(() => Object.values(state.nodes), [state.nodes]);
  const edges = useMemo(() => withStructuralEdges(nodes, Object.values(state.edges), state.related), [nodes, state.edges, state.related]);

  // Async layout, re-run when the id set / direction / reset tick changes.
  const idSig = useMemo(() => nodes.map((n) => n.id).sort().join(",") + "#" + edges.map((e) => e.id).sort().join(","), [nodes, edges]);
  useEffect(() => {
    let alive = true;
    const simple = (why: "big" | "failed") => {
      setPositions(simpleGraphLayout(nodes, sizesRef.current));
      setFallback(why);
    };
    // ELK runs on the main thread, so a large graph must not reach it.
    if (nodes.length > ELK_MAX_NODES || edges.length > ELK_MAX_EDGES) simple("big");
    else layoutGraph(nodes, edges, layoutDir, sizesRef.current).then(
      (p) => { if (alive) { setPositions(p); setFallback(null); } },
      () => { if (alive) simple("failed"); },
    );
    return () => { alive = false; };
  }, [idSig, layoutDir, layoutTick]);

  const extraKey = (extraReferences ?? []).join("|");
  const references = useMemo(() => {
    const own = (selKey ? selKey.split("|") : []).filter((s) => s.startsWith("pkg:")).map((s) => s.slice(4));
    return [...new Set([...own, ...(extraKey ? extraKey.split("|") : [])])];
  }, [selKey, extraKey]);

  /** Asset ids the user put on the graph (entity-level seeds, as `buildRequest` reads them): the reference entities. */
  const referenceAssets = useMemo(() => referenceAssetIds(selKey ? selKey.split("|") : []), [selKey]);

  /**
   * Seeds to look up a package's neighbours with. A package that is on the graph only through `ticket:` seeds is
   * looked up with those seeds, so only its ticketed entities count (as in the main graph); a plain `pkg:` seed of the
   * same package wins and the whole package is used.
   */
  const packageLookupSeeds = useCallback((name: string): string[] => {
    const sel = selKey ? selKey.split("|") : [];
    const ticketOnly = !sel.includes(`pkg:${name}`) && (extraKey ? extraKey.split("|") : []).includes(name);
    const tickets = sel.filter((s) => s.startsWith("ticket:"));
    return ticketOnly && tickets.length ? tickets : [name];
  }, [selKey, extraKey]);

  /** Fetch neighbours of one node and merge them in (never replaces). */
  const expandNeighbors = useCallback(async (node: GraphNode, direction: GraphDirection) => {
    // Asset nodes are explicit entity seeds (no ticket restriction applies); packages use their lookup seeds.
    const isPkg = node.kind === "package";
    const seeds = isPkg ? packageLookupSeeds(pkgName(node)) : node.asset_id ? [node.asset_id] : [];
    if (!seeds.length) return;
    const overrides: Partial<GraphRequest> = { level: isPkg ? "package" : "entity", seeds, direction, depth: 1 };
    const stale = () => latest.current.replaceKey !== replaceKey;
    setLoading(true);
    try {
      // Asked again if a scan finished meanwhile: the answer would be pre-scan data.
      let tick: number;
      let response: GraphResponse;
      do {
        tick = scanStore.tick(instanceId ?? "");
        response = await run(buildRequest(instanceId ?? "mock", [], state, overrides));
      } while (!stale() && tick !== scanStore.tick(instanceId ?? ""));
      if (stale()) return;
      for (const n of response.nodes) if (n.kind === "asset") hidden.current.delete(n.package);
      neighbors.current.set(`${node.id}|${direction}`, { nodeId: node.id, overrides });
      keepViewRef.current = false;
      dispatch({ type: "merge", response });
    } catch (e) {
      if (!stale()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!stale()) setLoading(false);
    }
  }, [instanceId, packageLookupSeeds, replaceKey, run, state]);

  /** "Expand outgoing/incoming" on a package: show only the entities of its neighbours that relate to it. */
  const expandRelated = useCallback(async (node: GraphNode, direction: "outgoing" | "incoming") => {
    const anchor = pkgName(node);
    const stale = () => latest.current.graphKey !== graphKey;
    setLoading(true);
    try {
      // Look the neighbours up first so packages that are not on the graph yet are found too. A ticket package is
      // looked up with its ticket seeds (relatedEntries below keeps only the anchor's neighbours).
      const found = await run(buildRequest(instanceId ?? "mock", [], { ...state, related: [] }, {
        level: "package", seeds: packageLookupSeeds(anchor), direction, depth: 1,
      }));
      if (stale()) return;
      const entries = relatedEntries([...Object.values(state.edges), ...found.edges], anchor, direction);
      if (!entries.length) setError(`No ${direction} dependencies of ${anchor} found.`);
      else dispatch({ type: "addRelated", entries, origin: anchor, menu: true });
    } catch (e) {
      if (!stale()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!stale()) setLoading(false);
    }
  }, [instanceId, graphKey, packageLookupSeeds, run, state]);

  const collapseRelated = useCallback((name: string, direction?: "outgoing" | "incoming") => {
    dispatch({
      type: "dropRelated",
      drop: (e) => (direction ? e.anchor === name && e.direction === direction : e.anchor === name || e.package === name),
    });
  }, []);

  /** The ">" button. Only the clicked package opens or closes; entries other open packages own stay. */
  const toggleRelated = useCallback((node: GraphNode) => {
    const name = pkgName(node);
    if (node.related_open) return dispatch({ type: "closeRelated", name });
    const entries = relatedEntriesForToggle(Object.values(state.edges), name, references);
    if (entries.length) dispatch({ type: "addRelated", entries, origin: name });
  }, [references, state.edges]);

  return {
    sizesRef,
    references, referenceAssets, expandRelated, collapseRelated, toggleRelated,
    state, nodes, edges, positions, fallback, loading, error, ready, layoutDir, keepViewRef,
    truncated: state.truncated,
    setLayoutDir: (dir: LayoutDirection) => { keepViewRef.current = false; setLayoutDir(dir); },
    relayout: () => { keepViewRef.current = false; setLayoutTick((t) => t + 1); },
    expandPackage: (name: string) => { hidden.current.delete(name); dispatch({ type: "expandPackage", name }); },
    collapsePackage: (name: string) => { keepViewRef.current = false; hidden.current.add(name); dispatch({ type: "collapsePackage", name }); },
    expandAll: () => {
      const names = nodes.filter((n) => n.kind === "package").map(pkgName).slice(0, EXPAND_ALL_LIMIT);
      names.forEach((n) => hidden.current.delete(n));
      dispatch({ type: "setExpanded", names: [...state.expandedPackages, ...names] });
    },
    setDirection: (direction: GraphDirection) => dispatch({ type: "setDirection", direction }),
    setDepth: (depth: number) => dispatch({ type: "setDepth", depth }),
    setFilters: (filters: GraphFilters) => dispatch({ type: "setFilters", filters }),
    reset: () => { dispatch({ type: "reset" }); setResetTick((t) => t + 1); },
    expandNeighbors,
  };
}
