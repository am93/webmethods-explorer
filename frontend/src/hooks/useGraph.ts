import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { fetchGraph, isMockMode } from "../api/graphApi";
import type { GraphDirection, GraphFilters, GraphNode, GraphRequest, GraphResponse } from "../api/graphTypes";
import {
  EXPAND_ALL_LIMIT, buildRequest, graphReducer, initialGraphState, pkgName, relatedEntries, relatedEntriesForToggle,
} from "../stores/graphStore";
import { mockGraph } from "../components/DependencyGraph/mock";
import { withStructuralEdges } from "../components/DependencyGraph/structure";
import { layoutGraph, type LayoutDirection, type Size } from "../components/DependencyGraph/layout";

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

export function useGraph({ instanceId, selection, mock, extraReferences }: UseGraphOptions) {
  const useMock = mock ?? isMockMode();
  const [state, dispatch] = useReducer(graphReducer, initialGraphState);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [layoutDir, setLayoutDir] = useState<LayoutDirection>("RIGHT");
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [layoutTick, setLayoutTick] = useState(0);
  // Sizes the user set (drag handles or "Resize to text"); the layout leaves room for them.
  const sizesRef = useRef<Record<string, Size>>({});
  const [resetTick, setResetTick] = useState(0);
  // Key of the query whose response REPLACED the graph. Set only when that response is applied, so an
  // aborted replace request is retried as a replace (not downgraded to a merge by the next request).
  const appliedReplaceKey = useRef<string | null>(null);
  const ready = useMock || !!instanceId;

  const run = useCallback(
    async (req: GraphRequest, signal?: AbortSignal): Promise<GraphResponse> =>
      useMock ? mockGraph(req) : fetchGraph(req, signal),
    [useMock],
  );

  const selKey = selection.join("|");
  const replaceKey = JSON.stringify([instanceId, selKey, state.direction, state.depth, state.filters, state.related, resetTick]);
  const expandedKey = state.expandedPackages.join("|");

  // Primary lazy load: replaces the graph when the query changes, merges when only expansion changed.
  useEffect(() => {
    if (!ready) return;
    const ctrl = new AbortController();
    const replace = appliedReplaceKey.current !== replaceKey;
    const req = buildRequest(instanceId ?? "mock", selKey ? selKey.split("|") : [], state);
    setLoading(true);
    setError(null);
    run(req, ctrl.signal)
      .then((response) => {
        if (ctrl.signal.aborted) return;
        if (replace) appliedReplaceKey.current = replaceKey;
        dispatch({ type: replace ? "replace" : "merge", response });
      })
      .catch((e: unknown) => { if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [ready, replaceKey, expandedKey, run]);

  const nodes = useMemo(() => Object.values(state.nodes), [state.nodes]);
  const edges = useMemo(() => withStructuralEdges(nodes, Object.values(state.edges), state.related), [nodes, state.edges, state.related]);

  // Async layout, re-run when the id set / direction / reset tick changes.
  const idSig = useMemo(() => nodes.map((n) => n.id).sort().join(",") + "#" + edges.map((e) => e.id).sort().join(","), [nodes, edges]);
  useEffect(() => {
    let alive = true;
    layoutGraph(nodes, edges, layoutDir, sizesRef.current).then((p) => { if (alive) setPositions(p); }).catch((e: unknown) => {
      if (alive) setError(e instanceof Error ? e.message : String(e));
    });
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
    const req = buildRequest(instanceId ?? "mock", [], state, {
      level: isPkg ? "package" : "entity", seeds, direction, depth: 1,
    });
    setLoading(true);
    try {
      dispatch({ type: "merge", response: await run(req) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [instanceId, packageLookupSeeds, run, state]);

  /** "Expand outgoing/incoming" on a package: show only the entities of its neighbours that relate to it. */
  const expandRelated = useCallback(async (node: GraphNode, direction: "outgoing" | "incoming") => {
    const anchor = pkgName(node);
    setLoading(true);
    try {
      // Look the neighbours up first so packages that are not on the graph yet are found too. A ticket package is
      // looked up with its ticket seeds (relatedEntries below keeps only the anchor's neighbours).
      const found = await run(buildRequest(instanceId ?? "mock", [], { ...state, related: [] }, {
        level: "package", seeds: packageLookupSeeds(anchor), direction, depth: 1,
      }));
      const entries = relatedEntries([...Object.values(state.edges), ...found.edges], anchor, direction);
      if (!entries.length) setError(`No ${direction} dependencies of ${anchor} found.`);
      else dispatch({ type: "addRelated", entries, origin: anchor, menu: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [instanceId, packageLookupSeeds, run, state]);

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
    state, nodes, edges, positions, loading, error, ready, layoutDir,
    truncated: state.truncated,
    setLayoutDir,
    relayout: () => setLayoutTick((t) => t + 1),
    expandPackage: (name: string) => dispatch({ type: "expandPackage", name }),
    collapsePackage: (name: string) => dispatch({ type: "collapsePackage", name }),
    expandAll: () => {
      const names = nodes.filter((n) => n.kind === "package").map(pkgName).slice(0, EXPAND_ALL_LIMIT);
      dispatch({ type: "setExpanded", names: [...state.expandedPackages, ...names] });
    },
    setDirection: (direction: GraphDirection) => dispatch({ type: "setDirection", direction }),
    setDepth: (depth: number) => dispatch({ type: "setDepth", depth }),
    setFilters: (filters: GraphFilters) => dispatch({ type: "setFilters", filters }),
    reset: () => { dispatch({ type: "reset" }); setResetTick((t) => t + 1); },
    expandNeighbors,
  };
}
