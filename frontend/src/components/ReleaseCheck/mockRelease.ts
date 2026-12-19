import { ApiError } from "../../api/http";
import type { Finding, FindingKind, PoolOut, ReleaseApi, ReleaseCheckOut, ReleaseGEdge, ReleaseGNode } from "../../api/releaseTypes";
import { KINDS } from "./findings";
import { normalizeTicket } from "./tickets";

/**
 * `?mockRelease=1`: an in-memory ticket pool and a release check computed from canned findings. Entity ids are the
 * ids of `?mockInventory=1` (PackageTree/mockInventory.ts), so "Open in explorer" works when both are set.
 */

/**
 * Packages and asset counts carrying each known mock ticket. Checking XYZ-1234 against the initial pool gives a
 * graph with every state: affected pool packages, several not affected ones (grayed out), a new-ticket-only package
 * (NotifyPkg) with edges both ways (to and from BillingPkg), and a package with more than three pool tickets (OrderPkg).
 */
const TICKETS: Record<string, { assets: number; packages: string[] }> = {
  "XYZ-1234": { assets: 4, packages: ["OrderPkg", "CommonPkg", "NotifyPkg"] },
  "XYZ-2000": { assets: 2, packages: ["OrderPkg", "DbAdapterPkg"] },
  "XYZ-2100": { assets: 4, packages: ["CommonPkg", "OrderPkg", "ReportingPkg", "CustomerPkg"] },
  "XYZ-2200": { assets: 4, packages: ["BillingPkg", "InventoryPkg", "ShippingPkg"] },
  "XYZ-2300": { assets: 5, packages: ["OrderPkg", "AuditPkg", "PricingPkg", "ArchivePkg"] },
  "XYZ-2400": { assets: 2, packages: ["OrderPkg", "SchedulerPkg"] },
};

const INITIAL_POOL = ["XYZ-1000", "XYZ-2000", "XYZ-2100", "XYZ-2200", "XYZ-2300", "XYZ-2400"];
let pool: string[] = [...INITIAL_POOL];

/** Back to the initial pool (tests). */
export function resetMockRelease(): void {
  pool = [...INITIAL_POOL];
}

const ent = (pkg: string, qn: string, type: string, tickets: string[]) => ({ id: `${pkg}/${qn}`, qualified_name: qn, type, package: pkg, tickets });
const other = (pkg: string, qn: string | null, tickets: string[]) => ({ id: qn ? `${pkg}/${qn}` : null, qualified_name: qn, package: pkg, tickets });
const SEVERITY: Record<FindingKind, number> = {
  shared_entity: 1, depends_on_pool_entity: 2, used_by_pool_entity: 2, depends_on_pool_package: 3, used_by_pool_package: 3, shared_package: 4,
};

const createOrder = ent("OrderPkg", "orders.api:createOrder", "flow", ["XYZ-2000", "XYZ-1234"]);
const cancelOrder = ent("OrderPkg", "orders.api:cancelOrder", "flow", ["XYZ-1234"]);
const logEvent = ent("CommonPkg", "common.util:logEvent", "flow", ["XYZ-1234"]);
const sendMail = ent("NotifyPkg", "notify.mail:sendMail", "flow", ["XYZ-1234"]);

/** Findings of the new ticket XYZ-1234 against every known pool ticket (filtered by the current pool on check). */
const FINDINGS_1234: Finding[] = [
  { kind: "shared_entity", package: "OrderPkg", entity: createOrder, other: other("OrderPkg", "orders.api:createOrder", createOrder.tickets),
    pool_tickets: ["XYZ-2000"], relationship_type: null, direction: null },
  { kind: "depends_on_pool_entity", package: "OrderPkg", entity: createOrder, other: other("DbAdapterPkg", "db.services:insertOrder", ["XYZ-2000"]),
    pool_tickets: ["XYZ-2000"], relationship_type: "references", direction: "uses" },
  { kind: "depends_on_pool_entity", package: "OrderPkg", entity: cancelOrder, other: other("OrderPkg", "orders.api:createOrder", createOrder.tickets),
    pool_tickets: ["XYZ-2000"], relationship_type: "references", direction: "uses" },
  { kind: "used_by_pool_package", package: "OrderPkg", entity: createOrder, other: other("OrderPkg", "orders.triggers:onOrderCreated", []),
    pool_tickets: ["XYZ-2000"], relationship_type: "invokes", direction: "used_by" },
  { kind: "depends_on_pool_package", package: "CommonPkg", entity: logEvent, other: other("BillingPkg", "billing.api:postInvoice", []),
    pool_tickets: ["XYZ-2200"], relationship_type: "references", direction: "uses" },
  { kind: "shared_package", package: "CommonPkg", entity: logEvent, other: null, pool_tickets: ["XYZ-2100"], relationship_type: null, direction: null },
  { kind: "depends_on_pool_entity", package: "NotifyPkg", entity: sendMail, other: other("DbAdapterPkg", "db.services:insertOrder", ["XYZ-2000"]),
    pool_tickets: ["XYZ-2000"], relationship_type: "references", direction: "uses" },
  { kind: "depends_on_pool_package", package: "NotifyPkg", entity: sendMail, other: other("BillingPkg", "billing.api:postInvoice", []),
    pool_tickets: ["XYZ-2200"], relationship_type: "references", direction: "uses" },
  { kind: "used_by_pool_entity", package: "NotifyPkg", entity: sendMail, other: other("BillingPkg", "billing.jobs:sendReminders", ["XYZ-2200"]),
    pool_tickets: ["XYZ-2200"], relationship_type: "invokes", direction: "used_by" },
].map((f) => ({ ...f, severity: SEVERITY[f.kind as FindingKind] }) as Finding);

const poolOut = (): PoolOut => ({
  tickets: [...pool].sort().map((t) => ({ ticket: t, asset_count: TICKETS[t]?.assets ?? 0, package_count: TICKETS[t]?.packages.length ?? 0 })),
  total: pool.length,
  max_tickets: 200,
});

const MAX = 200;
function validated(tickets: string[]): string[] {
  const out = tickets.map((t) => {
    const n = normalizeTicket(t);
    if (!n) throw new ApiError(422, `Invalid ticket: ${t}`);
    return n;
  });
  return [...new Set(out)];
}

const delay = () => new Promise((r) => setTimeout(r, 150));

function check(ticket: string): ReleaseCheckOut {
  const t = normalizeTicket(ticket);
  if (!t) throw new ApiError(422, "Invalid ticket: expected letters, a dash and digits, e.g. XYZ-1234");
  const warnings: string[] = [];
  const against = pool.filter((p) => p !== t);
  if (against.length !== pool.length) warnings.push(`${t} is part of the pool; it is compared with the rest of the pool.`);
  if (!TICKETS[t]) warnings.push(`No assets carry ${t}.`);
  const findings = t === "XYZ-1234" ? FINDINGS_1234.filter((f) => f.pool_tickets.some((p) => against.includes(p))) : [];
  if (findings.length) warnings.push("2 unresolved references of the new ticket were not checked.");
  const counts = Object.fromEntries(KINDS.map((k) => [k, findings.filter((f) => f.kind === k).length])) as Record<FindingKind, number>;
  const poolPkgs = new Map<string, string[]>();
  for (const p of against) for (const pkg of TICKETS[p]?.packages ?? []) poolPkgs.set(pkg, [...(poolPkgs.get(pkg) ?? []), p]);
  const hit = (pkg: string) => findings.filter((f) => f.package === pkg || f.other?.package === pkg).length;
  const newPkgs = TICKETS[t]?.packages ?? [];
  const nodes: ReleaseGNode[] = [...poolPkgs].map(([pkg, pts]) => ({
    id: `pkg:${pkg}`, package: pkg, role: "pool", state: hit(pkg) ? "match" : "dimmed", pool_tickets: pts,
    new_entity_count: newPkgs.includes(pkg) ? 1 : 0, finding_count: hit(pkg),
  }));
  for (const pkg of new Set(findings.map((f) => f.package))) {
    if (!poolPkgs.has(pkg)) nodes.push({ id: `pkg:${pkg}`, package: pkg, role: "new", state: "new", pool_tickets: [], new_entity_count: 1, finding_count: hit(pkg) });
  }
  // Aggregated package edges: new-ticket side -> pool side for depends_on_*, pool side -> new side for used_by_*.
  const edges = new Map<string, ReleaseGEdge>();
  for (const f of findings) {
    if (!f.other || f.other.package === f.package || f.kind.startsWith("shared")) continue;
    const [a, b] = f.kind.startsWith("depends") ? [f.package, f.other.package] : [f.other.package, f.package];
    const key = `${a}|${b}|${f.kind}`;
    const e = edges.get(key) ?? { source: `pkg:${a}`, target: `pkg:${b}`, kind: f.kind, count: 0 };
    edges.set(key, { ...e, count: e.count + 1 });
  }
  return {
    ticket: t,
    pool: against,
    summary: {
      ...counts,
      total: findings.length,
      conflicting_pool_packages: nodes.filter((n) => n.state === "match").length,
      new_ticket_entities: TICKETS[t]?.assets ?? 0,
      new_ticket_packages: newPkgs.length,
    },
    findings,
    graph: { nodes, edges: [...edges.values()] },
    warnings,
    truncated: false,
  };
}

export const mockReleaseApi: ReleaseApi = {
  getPool: async () => (await delay(), poolOut()),
  replacePool: async (_iid, tickets) => {
    await delay();
    const v = validated(tickets);
    if (v.length > MAX) throw new ApiError(422, `At most ${MAX} tickets`);
    pool = v;
    return poolOut();
  },
  addToPool: async (_iid, tickets) => {
    await delay();
    const v = [...new Set([...pool, ...validated(tickets)])];
    if (v.length > MAX) throw new ApiError(422, `At most ${MAX} tickets`);
    pool = v;
    return poolOut();
  },
  removeFromPool: async (_iid, ticket) => {
    await delay();
    pool = pool.filter((p) => p !== ticket.toUpperCase());
  },
  check: async (_iid, ticket) => (await delay(), check(ticket)),
};
