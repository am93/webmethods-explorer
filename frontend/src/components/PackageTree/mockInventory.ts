import type {
  AssetOut,
  DependencyOut,
  InventoryApi,
  InstanceOut,
  PackageOut,
  TreeNode,
} from "../../api/inventoryTypes";
import { compareTickets } from "../ReleaseCheck/tickets";

const NOW = "2026-05-01T10:00:00Z";

const instance: InstanceOut = {
  id: "inst-1", name: "dev-packages (mock)", scan_config: { source: "folder", folder_path: "/mock/Packages" },
  created_at: NOW, updated_at: NOW,
};

function mk(pkg: string, ns: string, name: string, type: string, extra: Partial<AssetOut> = {}): AssetOut {
  const qn = ns ? `${ns}:${name}` : name;
  return {
    id: `${pkg}/${qn}`, instance_id: instance.id, package_name: pkg, qualified_name: qn, namespace_path: ns,
    name, asset_type: type, subtype: null, display_name: null, description: `${name} (${type})`,
    visibility: null, deprecated: false, version: "1.0", tags: [], checksum: `sha1:${name.length}ab9`,
    first_discovered_at: NOW, last_scanned_at: NOW, last_modified_at: null, extraction_status: "ok",
    extraction_error: null, references_error: null, dependents_error: null, last_change_date: null, tickets: [], ...extra,
  };
}

/** Change lines in the node comment (the team's own convention: `date: user: ticket: description`). */
function changed(lines: [string, string, string, string][]): Partial<AssetOut> {
  return {
    description: lines.map((l) => l.join(": ")).join("\n"),
    last_change_date: lines.map((l) => l[0]).sort().at(-1) ?? null,
    tickets: [...new Set(lines.map((l) => l[2]))],
  };
}

/** Whole-name, case-insensitive ticket match like the backend; a blank ticket matches everything. */
const hasTicket = (a: AssetOut, ticket?: string) => {
  const t = (ticket ?? "").trim().toUpperCase();
  return !t || a.tickets.includes(t);
};

export const MOCK_ASSETS: AssetOut[] = [
  mk("OrderPkg", "orders.api", "createOrder", "flow", {
    tags: ["public", "rest"],
    ...changed([
      ["2026-11-20", "jdoe", "XYZ-2000", "Write the order through the DB adapter"],
      ["2026-12-07", "jdoe", "XYZ-1234", "Validate the order lines"],
    ]),
  }),
  mk("OrderPkg", "orders.api", "cancelOrder", "flow", changed([["2026-12-05", "jdoe", "XYZ-1234", "Log cancellations"]])),
  mk("OrderPkg", "orders.api", "legacySubmit", "flow", { deprecated: true }),
  mk("OrderPkg", "orders.docs", "Order", "document"),
  mk("OrderPkg", "orders.docs", "OrderLine", "document"),
  mk("OrderPkg", "orders.triggers", "onOrderCreated", "trigger"),
  mk("OrderPkg", "orders.util", "calcTotals", "java_service", {
    extraction_status: "partial", references_error: "pub.assets:getPackageAssets timed out", dependents_error: null,
  }),
  mk("OrderPkg", "", "rootService", "flow"),
  mk("CommonPkg", "common.util", "logEvent", "flow", changed([["2026-12-01", "NovakJ", "XYZ-1234", "Add the order id to the log"]])),
  mk("CommonPkg", "common.util", "formatDate", "java_service"),
  mk("CommonPkg", "common.docs", "Envelope", "document"),
  mk("DbAdapterPkg", "db.connections", "orderDb", "adapter_connection"),
  mk("DbAdapterPkg", "db.services", "insertOrder", "adapter_service", {
    extraction_status: "error", extraction_error: "Could not parse node.ndf: unexpected EOF",
    references_error: "HTTP 403 from getPackageAssets", dependents_error: "HTTP 403 from getPackageAssets",
    ...changed([["2026-11-18", "NovakJ", "XYZ-2000", "New insert service"]]),
  }),
];

const PACKAGES: PackageOut[] = ["OrderPkg", "CommonPkg", "DbAdapterPkg", "NeverScannedPkg"].map((name, i) => {
  const n = MOCK_ASSETS.filter((a) => a.package_name === name);
  const bad = n.filter((a) => a.extraction_status !== "ok").length;
  return {
    id: `pkg-${i}`, name, version: "1.0.0", enabled: name !== "NeverScannedPkg", description: `${name} package`,
    asset_count: n.length, last_scanned_at: name === "NeverScannedPkg" ? null : NOW,
    coverage: { assets_total: n.length, assets_with_dependency_errors: bad, ratio: n.length ? 1 - bad / n.length : 0 },
  };
});

function dep(src: string, tgt: string | null, conf: DependencyOut["confidence"], extra: Partial<DependencyOut> = {}): DependencyOut {
  const s = MOCK_ASSETS.find((a) => a.id === src)!;
  const t = tgt ? MOCK_ASSETS.find((a) => a.id === tgt) : undefined;
  return {
    id: `d-${src}-${tgt ?? extra.target_ref}`, source_asset_id: src, target_asset_id: tgt, source_package: s.package_name,
    target_package: t?.package_name ?? null, target_ref: null, relationship_type: "references",
    discovery_method: conf === "server_reported" ? "server_reported" : conf, evidence_source: "getPackageAssets",
    confidence: conf, resolution_status: tgt ? "resolved" : "unresolved", extracted_at: NOW, evidence: null, ...extra,
  };
}

const DEPS: DependencyOut[] = [
  dep("OrderPkg/orders.api:createOrder", "OrderPkg/orders.docs:Order", "server_reported"),
  dep("OrderPkg/orders.api:createOrder", "CommonPkg/common.util:logEvent", "static"),
  dep("OrderPkg/orders.api:createOrder", "DbAdapterPkg/db.services:insertOrder", "inferred", { discovery_method: "inferred" }),
  dep("OrderPkg/orders.api:createOrder", null, "unresolved", { target_ref: "ext.partner:notifyShipping" }),
  dep("OrderPkg/orders.triggers:onOrderCreated", "OrderPkg/orders.api:createOrder", "server_reported", { relationship_type: "invokes" }),
  dep("OrderPkg/orders.api:cancelOrder", "OrderPkg/orders.api:createOrder", "static"),
  dep("DbAdapterPkg/db.services:insertOrder", "DbAdapterPkg/db.connections:orderDb", "server_reported"),
];

function treeChildren(pkg: string, path: string, ticket?: string): TreeNode[] {
  const assets = MOCK_ASSETS.filter((a) => a.package_name === pkg && hasTicket(a, ticket));
  const prefix = path ? `${path}.` : "";
  const folders = new Map<string, number>();
  const leaves: TreeNode[] = [];
  for (const a of assets) {
    const ns = a.namespace_path;
    if (ns === path) {
      leaves.push({ kind: "asset", key: a.id, label: a.name, asset_type: a.asset_type, asset_id: a.id });
    } else if (ns.startsWith(prefix) && (path !== "" || ns !== "")) {
      const seg = ns.slice(prefix.length).split(".")[0];
      folders.set(seg, (folders.get(seg) ?? 0) + 1);
    }
  }
  const fnodes: TreeNode[] = [...folders].sort().map(([seg, n]) => ({
    kind: "folder", key: `${prefix}${seg}`, label: seg, child_count: n,
  }));
  return [...fnodes, ...leaves.sort((a, b) => a.label.localeCompare(b.label))];
}

export const mockInventoryApi: InventoryApi = {
  listInstances: async () => [instance],
  listPackages: async (_i, ticket) => {
    const items = PACKAGES.filter((p) => !ticket?.trim() || MOCK_ASSETS.some((a) => a.package_name === p.name && hasTicket(a, ticket)));
    return { items, total: items.length, limit: 500, offset: 0 };
  },
  packageTree: async (_i, pkg, path, ticket) => ({ nodes: treeChildren(pkg, path, ticket) }),
  packageTickets: async (_i, pkg) => {
    const counts = new Map<string, number>();
    for (const a of MOCK_ASSETS) if (a.package_name === pkg) for (const t of a.tickets) counts.set(t, (counts.get(t) ?? 0) + 1);
    const tickets = [...counts].map(([ticket, asset_count]) => ({ ticket, asset_count })).sort((x, y) => compareTickets(x.ticket, y.ticket));
    return { package: pkg, tickets };
  },
  asset: async (id) => {
    const a = MOCK_ASSETS.find((x) => x.id === id);
    if (!a) throw new Error(`asset ${id}: HTTP 404`);
    return { ...a, raw: {} };
  },
  search: async ({ q, filters, ticket, limit = 50, offset = 0 }) => {
    const needle = q.trim().toLowerCase();
    const hits = MOCK_ASSETS.filter(
      (a) =>
        (a.qualified_name.toLowerCase().includes(needle) || (a.description ?? "").toLowerCase().includes(needle)) &&
        (!filters.package || a.package_name === filters.package) &&
        (!filters.type || a.asset_type === filters.type) &&
        (filters.deprecated === "any" || String(a.deprecated) === filters.deprecated) &&
        (!filters.extraction_status || a.extraction_status === filters.extraction_status) &&
        hasTicket(a, ticket),
    );
    return { items: hits.slice(offset, offset + limit), total: hits.length, limit, offset };
  },
  problemAssets: async (_i, pkg, limit) => {
    const hits = MOCK_ASSETS.filter(
      (a) => a.package_name === pkg && (a.extraction_status !== "ok" || a.references_error || a.dependents_error),
    );
    return { items: hits.slice(0, limit), total: hits.length, limit, offset: 0 };
  },
  ticketAssets: async (_i, ticket, limit, offset) => {
    const hits = MOCK_ASSETS.filter((a) => hasTicket(a, ticket));
    return { items: hits.slice(offset, offset + limit), total: hits.length, limit, offset };
  },
  assetTypes: async () => {
    const m = new Map<string, number>();
    for (const a of MOCK_ASSETS) m.set(a.asset_type, (m.get(a.asset_type) ?? 0) + 1);
    return [...m].map(([asset_type, count]) => ({ asset_type, count }));
  },
  dependencies: async (id, direction) => ({
    items: DEPS.filter((d) => (direction === "outgoing" ? d.source_asset_id === id : d.target_asset_id === id)),
    truncated: false,
  }),
};
