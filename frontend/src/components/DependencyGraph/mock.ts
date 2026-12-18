import type { GraphEdge, GraphNode, GraphRequest, GraphResponse } from "../../api/graphTypes";

const pkg = (name: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id: `pkg:${name}`, kind: "package", label: name, package: name,
  expandable: true, expanded: false, coverage: 1, ...extra,
});
const asset = (pkgN: string, name: string, asset_type: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id: `asset:${pkgN}.${name}`, kind: "asset", label: name, package: pkgN, asset_type,
  asset_id: `${pkgN}.${name}`, expandable: true, expanded: false, extraction_status: "ok", ...extra,
});
const edge = (s: string, t: string, rel: string, extra: Partial<GraphEdge> = {}): GraphEdge => ({
  id: `${s}->${t}:${rel}`, source: s, target: t, relationship_type: rel, confidence: "server_reported",
  resolution_status: "resolved", discovery_methods: ["references_api"], count: 1, has_error: false, ...extra,
});

export const MOCK_PACKAGES: GraphNode[] = [
  pkg("OrderMgmt", { coverage: 0.92 }), pkg("CustomerAPI", { coverage: 0.7 }),
  pkg("SharedUtils", { coverage: 1 }), pkg("BillingAdapters", { coverage: 0.4 }),
];
export const MOCK_ASSETS: GraphNode[] = [
  asset("OrderMgmt", "processOrder", "flow"),
  asset("OrderMgmt", "validateOrder", "java"),
  asset("OrderMgmt", "OrderDoc", "document"),
  asset("OrderMgmt", "onOrderCreated", "trigger"),
  asset("CustomerAPI", "getCustomer", "rest_descriptor"),
  asset("CustomerAPI", "CustomerSchema", "schema"),
  asset("SharedUtils", "logEvent", "flow", { extraction_status: "partial" }),
  asset("BillingAdapters", "billingDb", "adapter_service"),
  asset("BillingAdapters", "invoiceNotify", "adapter_notification", { extraction_status: "error" }),
  asset("SharedUtils", "legacyHelper", "other"),
];
const A = (n: string) => `asset:${n}`;
export const MOCK_EDGES: GraphEdge[] = [
  edge("pkg:OrderMgmt", "pkg:CustomerAPI", "package_dependency", { count: 3 }),
  edge("pkg:OrderMgmt", "pkg:SharedUtils", "package_dependency", { count: 5, confidence: "static", discovery_methods: ["static"] }),
  edge("pkg:OrderMgmt", "pkg:BillingAdapters", "package_dependency", { count: 2, confidence: "inferred", discovery_methods: ["name_match"] }),
  edge("pkg:BillingAdapters", "pkg:SharedUtils", "package_dependency"),
  edge("pkg:SharedUtils", "pkg:OrderMgmt", "package_dependency", { confidence: "inferred", discovery_methods: ["name_match"] }), // cycle
  edge(A("OrderMgmt.processOrder"), A("OrderMgmt.validateOrder"), "invokes"),
  edge(A("OrderMgmt.processOrder"), A("OrderMgmt.OrderDoc"), "uses_document"),
  edge(A("OrderMgmt.processOrder"), A("CustomerAPI.getCustomer"), "invokes"),
  edge(A("OrderMgmt.processOrder"), A("SharedUtils.logEvent"), "invokes", { confidence: "static", discovery_methods: ["static"] }),
  edge(A("OrderMgmt.onOrderCreated"), A("OrderMgmt.processOrder"), "invokes"),
  edge(A("SharedUtils.logEvent"), A("OrderMgmt.processOrder"), "invokes", { confidence: "inferred", discovery_methods: ["name_match"] }), // cycle
  edge(A("CustomerAPI.getCustomer"), A("CustomerAPI.CustomerSchema"), "references"),
  edge(A("OrderMgmt.processOrder"), A("BillingAdapters.billingDb"), "invokes", { has_error: true, resolution_status: "error" }),
  edge(A("BillingAdapters.invoiceNotify"), A("BillingAdapters.billingDb"), "invokes"),
  edge(A("SharedUtils.logEvent"), A("SharedUtils.legacyHelper"), "invokes", { confidence: "static", discovery_methods: ["static"] }),
  edge(A("OrderMgmt.validateOrder"), "unres:ab12", "invokes", { confidence: "unresolved", resolution_status: "unresolved" }),
];
const UNRES: GraphNode = {
  id: "unres:ab12", kind: "unresolved", label: "com.acme.MissingService", package: "",
  expandable: false, expanded: false,
};

/** Fixture backend: applies expand_packages and filters like the real server would. */
export function mockGraph(req: GraphRequest): GraphResponse {
  const f = req.filters;
  const expanded = new Set(req.expand_packages);
  const all = [...MOCK_PACKAGES, ...MOCK_ASSETS, UNRES];
  const visible = (n: GraphNode) => {
    if (n.kind === "package") return !f.packages?.length || f.packages.includes(n.package);
    if (n.kind === "unresolved") return true;
    if (!expanded.has(n.package)) return false;
    if (f.asset_types?.length && !f.asset_types.includes(n.asset_type ?? "other")) return false;
    return !f.packages?.length || f.packages.includes(n.package);
  };
  const ids = new Set(all.filter(visible).map((n) => n.id));
  const edges = MOCK_EDGES.filter((e) => {
    if (!ids.has(e.source) || !ids.has(e.target)) return false;
    if (!f.show_intra_package) {
      const a = all.find((n) => n.id === e.source), b = all.find((n) => n.id === e.target);
      if (a && b && a.kind === "asset" && b.kind === "asset" && a.package === b.package) return false;
    }
    if (f.relationship_types?.length && !f.relationship_types.includes(e.relationship_type)) return false;
    if (f.confidences?.length && !f.confidences.includes(e.confidence)) return false;
    if (f.resolution_statuses?.length && !f.resolution_statuses.includes(e.resolution_status)) return false;
    return true;
  });
  const nodes = all.filter((n) => ids.has(n.id)).map((n) => (n.kind === "package" ? { ...n, expanded: expanded.has(n.package) } : n));
  const used = new Set(edges.flatMap((e) => [e.source, e.target]));
  const outNodes = nodes.filter((n) => n.kind !== "unresolved" || used.has(n.id));
  return {
    nodes: outNodes, edges, truncated: false,
    stats: { nodes: outNodes.length, edges: edges.length, unresolved: outNodes.filter((n) => n.kind === "unresolved").length },
  };
}
