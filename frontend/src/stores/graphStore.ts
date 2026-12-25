import type {
  GraphDirection, GraphEdge, GraphFilters, GraphNode, GraphRequest, GraphResponse, RelatedExpansion,
} from "../api/graphTypes";

export const MAX_NODES = 300;
export const EXPAND_ALL_LIMIT = 8;

export interface GraphState {
  nodes: Record<string, GraphNode>;
  edges: Record<string, GraphEdge>;
  expandedPackages: string[];
  related: RelatedExpansion[];
  /** Who opened each `related` entry (by `relatedKey`): the packages whose ">" or "Expand outgoing/incoming" added it. */
  owners: Record<string, string[]>;
  /** Packages opened through "Expand outgoing/incoming": the packages their entries draw read open as well. */
  opened: string[];
  truncated: boolean;
  direction: GraphDirection;
  depth: number;
  filters: GraphFilters;
}

export const initialGraphState: GraphState = {
  nodes: {}, edges: {}, expandedPackages: [], related: [], owners: {}, opened: [], truncated: false,
  direction: "both", depth: 1, filters: {},
};

export type GraphAction =
  | { type: "merge"; response: GraphResponse }
  | { type: "replace"; response: GraphResponse }
  | { type: "expandPackage"; name: string }
  | { type: "collapsePackage"; name: string }
  | { type: "setExpanded"; names: string[] }
  | { type: "addRelated"; entries: RelatedExpansion[]; origin?: string; menu?: boolean }
  | { type: "dropRelated"; drop: (e: RelatedExpansion) => boolean }
  | { type: "closeRelated"; name: string }
  | { type: "setDirection"; direction: GraphDirection }
  | { type: "setDepth"; depth: number }
  | { type: "setFilters"; filters: GraphFilters }
  | { type: "reset" };

export function pkgName(node: GraphNode): string {
  return node.kind === "package" ? node.id.replace(/^pkg:/, "") : node.package;
}

export function mergeGraph(state: GraphState, res: GraphResponse): GraphState {
  const nodes = { ...state.nodes };
  // The backend limits each response, not the sum of them: nodes already shown stay, new ones stop at the limit.
  let count = Object.keys(nodes).length;
  const dropped = new Set<string>();
  for (const n of res.nodes) {
    if (!nodes[n.id]) {
      if (count >= MAX_NODES) { dropped.add(n.id); continue; }
      count++;
    }
    nodes[n.id] = { ...nodes[n.id], ...n };
  }
  const edges = { ...state.edges };
  for (const e of res.edges) if (!dropped.has(e.source) && !dropped.has(e.target)) edges[e.id] = e;
  // Package nodes whose assets are shown must read as expanded.
  const exp = new Set(state.expandedPackages);
  for (const id of Object.keys(nodes)) {
    const n = nodes[id];
    if (n.kind === "package" && exp.has(pkgName(n)) && !n.expanded) nodes[id] = { ...n, expanded: true };
  }
  // A later merge may bring back some of what was cut, but not knowably all of it: the warning holds until a replace.
  const truncated = state.truncated || res.truncated || dropped.size > 0;
  return withRelatedOpen({ ...state, nodes, edges, truncated });
}

/**
 * A package reads as related-open when the user opened it: it owns an entry (its ">" or "Expand outgoing/incoming"),
 * or its entities are drawn by an "Expand outgoing/incoming" (or by an entry nobody owns). A package whose entities
 * are only drawn as the counterpart of another package's ">" does not read open, and neither does a mere anchor (the
 * backend marks every anchor and package open, which made all reference packages read open after one click).
 */
function withRelatedOpen(state: GraphState): GraphState {
  const open = new Set<string>(state.opened);
  for (const e of state.related) {
    const own = state.owners[relatedKey(e)] ?? [];
    own.forEach((p) => open.add(p));
    if (!own.length || own.some((p) => state.opened.includes(p))) open.add(e.package);
  }
  let nodes = state.nodes;
  for (const [id, n] of Object.entries(state.nodes)) {
    if (n.kind !== "package" || !!n.related_open === open.has(pkgName(n))) continue;
    if (nodes === state.nodes) nodes = { ...state.nodes };
    nodes[id] = { ...n, related_open: open.has(pkgName(n)) };
  }
  return nodes === state.nodes ? state : { ...state, nodes };
}

/** Keep only `next` of the related entries (and their owners); `close` leaves the opened list as well. */
function keepRelated(state: GraphState, next: RelatedExpansion[], owners: Record<string, string[]>, close?: string): GraphState {
  const keys = new Set(next.map(relatedKey));
  const kept: Record<string, string[]> = {};
  for (const [k, o] of Object.entries(owners)) if (keys.has(k)) kept[k] = o;
  const owning = new Set(Object.values(kept).flat());
  const opened = state.opened.filter((p) => p !== close && owning.has(p));
  return withRelatedOpen({ ...state, related: next, owners: kept, opened });
}

export function collapsePackage(state: GraphState, name: string): GraphState {
  const nodes: Record<string, GraphNode> = {};
  const removed = new Set<string>();
  for (const [id, n] of Object.entries(state.nodes)) {
    if (n.kind === "asset" && n.package === name) removed.add(id);
    else nodes[id] = n.id === `pkg:${name}` ? { ...n, expanded: false } : n;
  }
  const edges: Record<string, GraphEdge> = {};
  for (const [id, e] of Object.entries(state.edges)) {
    if (!removed.has(e.source) && !removed.has(e.target)) edges[id] = e;
  }
  return { ...state, nodes, edges, expandedPackages: state.expandedPackages.filter((p) => p !== name) };
}

export function graphReducer(state: GraphState, a: GraphAction): GraphState {
  switch (a.type) {
    case "merge":
      return mergeGraph(state, a.response);
    case "replace":
      return mergeGraph({ ...state, nodes: {}, edges: {}, truncated: false }, a.response);
    case "expandPackage":
      return state.expandedPackages.includes(a.name)
        ? state
        : { ...state, expandedPackages: [...state.expandedPackages, a.name] };
    case "collapsePackage":
      return collapsePackage(state, a.name);
    case "setExpanded":
      return { ...state, expandedPackages: [...new Set(a.names)] };
    case "addRelated": {
      const have = new Set(state.related.map(relatedKey));
      const add = a.entries.filter((e) => !have.has(relatedKey(e)));
      const owners = { ...state.owners };
      let owned = false;
      if (a.origin) {
        for (const e of a.entries) {
          const k = relatedKey(e);
          if ((owners[k] ?? []).includes(a.origin)) continue;
          owners[k] = [...(owners[k] ?? []), a.origin];
          owned = true;
        }
      }
      const opened = a.menu && a.origin && !state.opened.includes(a.origin) ? [...state.opened, a.origin] : state.opened;
      if (!add.length && !owned && opened === state.opened) return state;
      return withRelatedOpen({ ...state, related: [...state.related, ...add], owners: owned ? owners : state.owners, opened });
    }
    case "dropRelated":
      return keepRelated(state, state.related.filter((e) => !a.drop(e)), state.owners);
    case "closeRelated": {
      // The ">" on an open package: give up its ownership; entries nobody else owns go. A package that owns nothing
      // (drawn by an "Expand outgoing/incoming" or by an unowned entry) closes the old way: everything naming it goes.
      const name = a.name;
      const ownsAny = Object.values(state.owners).some((o) => o.includes(name));
      if (!ownsAny) {
        return keepRelated(state, state.related.filter((e) => e.anchor !== name && e.package !== name), state.owners, name);
      }
      const owners: Record<string, string[]> = {};
      const next = state.related.filter((e) => {
        const k = relatedKey(e);
        const own = state.owners[k] ?? [];
        if (!own.includes(name)) { if (own.length) owners[k] = own; return true; }
        const rest = own.filter((p) => p !== name);
        if (rest.length) owners[k] = rest;
        return rest.length > 0;
      });
      return keepRelated(state, next, owners, name);
    }
    case "setDirection":
      return { ...state, direction: a.direction };
    case "setDepth":
      return { ...state, depth: Math.min(10, Math.max(1, a.depth)) };
    case "setFilters":
      return { ...state, filters: a.filters };
    case "reset":
      return { ...initialGraphState, direction: state.direction };
  }
}

function pruneFilters(f: GraphFilters): GraphFilters {
  const out: GraphFilters = {};
  for (const [k, v] of Object.entries(f)) {
    if (Array.isArray(v) && v.length) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/**
 * Seeds: "pkg:<name>" selects package-level seeds (sent as the bare name), "ticket:<T>" is a package-level seed sent
 * as is (every package with the ticket), anything else is an entity id.
 */
export function buildRequest(
  instanceId: string,
  selection: string[],
  state: Pick<GraphState, "direction" | "depth" | "filters" | "expandedPackages"> & { related?: RelatedExpansion[] },
  overrides: Partial<GraphRequest> = {},
): GraphRequest {
  const isTicket = (s: string) => s.startsWith("ticket:");
  const pkgSeeds = selection.flatMap((s) => (s.startsWith("pkg:") ? [s.slice(4)] : isTicket(s) ? [s] : []));
  const entitySeeds = selection.filter((s) => !s.startsWith("pkg:") && !isTicket(s)).map((s) => s.replace(/^asset:/, ""));
  const entity = entitySeeds.length > 0;
  return {
    instance_id: instanceId,
    level: entity ? "entity" : "package",
    seeds: entity ? entitySeeds : pkgSeeds,
    direction: state.direction,
    depth: state.depth,
    expand_packages: state.expandedPackages,
    expand_related: state.related ?? [],
    filters: pruneFilters(state.filters),
    max_nodes: MAX_NODES,
    ...overrides,
  };
}

export const relatedKey = (e: RelatedExpansion) => `${e.anchor}|${e.package}|${e.direction}`;

const isPkgEdge = (e: GraphEdge) => e.source.startsWith("pkg:") && e.target.startsWith("pkg:");

/** Neighbour packages of `anchor` in one direction, taken from the package edges currently known. */
export function relatedEntries(edges: GraphEdge[], anchor: string, direction: "outgoing" | "incoming"): RelatedExpansion[] {
  const me = `pkg:${anchor}`;
  const out = new Map<string, RelatedExpansion>();
  for (const e of edges) {
    if (!isPkgEdge(e)) continue;
    const other = direction === "outgoing" ? (e.source === me ? e.target : null) : (e.target === me ? e.source : null);
    if (!other || other === me) continue;
    const entry: RelatedExpansion = { anchor, package: other.slice(4), direction };
    out.set(relatedKey(entry), entry);
  }
  return [...out.values()];
}

/**
 * What the ">" button opens. A reference package opens the related entities of its neighbours, except that another
 * reference package is never opened: for it, the clicked package's own entities related to it are shown instead.
 * Any other package opens its entities that relate to the reference packages (or, when none is adjacent, to its
 * neighbours).
 */
export function relatedEntriesForToggle(edges: GraphEdge[], name: string, references: string[]): RelatedExpansion[] {
  if (references.includes(name)) {
    const flip = { outgoing: "incoming", incoming: "outgoing" } as const;
    return (["outgoing", "incoming"] as const).flatMap((d) =>
      relatedEntries(edges, name, d).map((e) =>
        references.includes(e.package) ? { anchor: e.package, package: name, direction: flip[d] } : e));
  }
  const me = `pkg:${name}`;
  const adjacent = new Set<string>();
  for (const e of edges) {
    if (!isPkgEdge(e)) continue;
    if (e.source === me) adjacent.add(e.target.slice(4));
    if (e.target === me) adjacent.add(e.source.slice(4));
  }
  const anchors = [...adjacent].filter((p) => references.includes(p));
  const use = anchors.length ? anchors : [...adjacent];
  const out: RelatedExpansion[] = [];
  for (const a of use) {
    out.push(...relatedEntries(edges, a, "outgoing").filter((x) => x.package === name));
    out.push(...relatedEntries(edges, a, "incoming").filter((x) => x.package === name));
  }
  return out;
}

/** Upstream = dependents (consume the node), downstream = dependencies. Cycle-safe BFS. */
export function highlightSets(edges: GraphEdge[], selected: string[]) {
  const out = new Map<string, string[]>();
  const inc = new Map<string, string[]>();
  for (const e of edges) {
    (out.get(e.source) ?? out.set(e.source, []).get(e.source)!).push(e.target);
    (inc.get(e.target) ?? inc.set(e.target, []).get(e.target)!).push(e.source);
  }
  const walk = (adj: Map<string, string[]>) => {
    const seen = new Set<string>();
    const q = [...selected];
    while (q.length) {
      for (const n of adj.get(q.shift()!) ?? []) {
        if (!seen.has(n)) { seen.add(n); q.push(n); }
      }
    }
    for (const s of selected) seen.delete(s);
    return seen;
  };
  return { downstream: walk(out), upstream: walk(inc) };
}
