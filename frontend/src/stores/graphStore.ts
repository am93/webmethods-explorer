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
  truncated: boolean;
  direction: GraphDirection;
  depth: number;
  filters: GraphFilters;
}

export const initialGraphState: GraphState = {
  nodes: {}, edges: {}, expandedPackages: [], related: [], truncated: false,
  direction: "both", depth: 1, filters: {},
};

export type GraphAction =
  | { type: "merge"; response: GraphResponse }
  | { type: "replace"; response: GraphResponse }
  | { type: "expandPackage"; name: string }
  | { type: "collapsePackage"; name: string }
  | { type: "setExpanded"; names: string[] }
  | { type: "addRelated"; entries: RelatedExpansion[] }
  | { type: "dropRelated"; drop: (e: RelatedExpansion) => boolean }
  | { type: "setDirection"; direction: GraphDirection }
  | { type: "setDepth"; depth: number }
  | { type: "setFilters"; filters: GraphFilters }
  | { type: "reset" };

export function pkgName(node: GraphNode): string {
  return node.kind === "package" ? node.id.replace(/^pkg:/, "") : node.package;
}

export function mergeGraph(state: GraphState, res: GraphResponse): GraphState {
  const nodes = { ...state.nodes };
  for (const n of res.nodes) nodes[n.id] = { ...nodes[n.id], ...n };
  const edges = { ...state.edges };
  for (const e of res.edges) edges[e.id] = e;
  // Package nodes whose assets are shown must read as expanded.
  const exp = new Set(state.expandedPackages);
  for (const id of Object.keys(nodes)) {
    const n = nodes[id];
    if (n.kind === "package" && exp.has(pkgName(n)) && !n.expanded) nodes[id] = { ...n, expanded: true };
  }
  return { ...state, nodes, edges, truncated: res.truncated };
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
      return mergeGraph({ ...state, nodes: {}, edges: {} }, a.response);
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
      return add.length ? { ...state, related: [...state.related, ...add] } : state;
    }
    case "dropRelated": {
      const next = state.related.filter((e) => !a.drop(e));
      return next.length === state.related.length ? state : { ...state, related: next };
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
 * What the ">" button opens. A reference package opens the related entities of all its neighbours; any other
 * package opens its entities that relate to the reference packages (or, when none is adjacent, to its neighbours).
 */
export function relatedEntriesForToggle(edges: GraphEdge[], name: string, references: string[]): RelatedExpansion[] {
  if (references.includes(name)) return [...relatedEntries(edges, name, "outgoing"), ...relatedEntries(edges, name, "incoming")];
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
