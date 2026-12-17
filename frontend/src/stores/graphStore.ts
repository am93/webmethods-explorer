import type {
  GraphDirection, GraphEdge, GraphFilters, GraphNode, GraphRequest, GraphResponse,
} from "../api/graphTypes";

export const MAX_NODES = 300;
export const EXPAND_ALL_LIMIT = 8;

export interface GraphState {
  nodes: Record<string, GraphNode>;
  edges: Record<string, GraphEdge>;
  expandedPackages: string[];
  truncated: boolean;
  direction: GraphDirection;
  depth: number;
  filters: GraphFilters;
}

export const initialGraphState: GraphState = {
  nodes: {}, edges: {}, expandedPackages: [], truncated: false,
  direction: "both", depth: 1, filters: {},
};

export type GraphAction =
  | { type: "merge"; response: GraphResponse }
  | { type: "replace"; response: GraphResponse }
  | { type: "expandPackage"; name: string }
  | { type: "collapsePackage"; name: string }
  | { type: "setExpanded"; names: string[] }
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

/** Seeds: "pkg:<name>" selects package-level seeds, anything else is an entity id. */
export function buildRequest(
  instanceId: string,
  selection: string[],
  state: Pick<GraphState, "direction" | "depth" | "filters" | "expandedPackages">,
  overrides: Partial<GraphRequest> = {},
): GraphRequest {
  const pkgSeeds = selection.filter((s) => s.startsWith("pkg:")).map((s) => s.slice(4));
  const entitySeeds = selection.filter((s) => !s.startsWith("pkg:")).map((s) => s.replace(/^asset:/, ""));
  const entity = entitySeeds.length > 0;
  return {
    instance_id: instanceId,
    level: entity ? "entity" : "package",
    seeds: entity ? entitySeeds : pkgSeeds,
    direction: state.direction,
    depth: state.depth,
    expand_packages: state.expandedPackages,
    filters: pruneFilters(state.filters),
    max_nodes: MAX_NODES,
    ...overrides,
  };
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
