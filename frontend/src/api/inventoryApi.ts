import { request } from "./http";
import type { InventoryApi, Page, PackageOut, SearchQuery } from "./inventoryTypes";
import { mockInventoryApi } from "../components/PackageTree/mockInventory";

/** `&ticket=<T>` with the trimmed ticket, or "" when it is blank (a blank ticket would mean no filter). */
export function ticketParam(ticket: string | null | undefined): string {
  const t = (ticket ?? "").trim();
  return t ? `&ticket=${encodeURIComponent(t)}` : "";
}

/** Build the GET /search query string; empty filters are omitted. */
export function buildSearchParams(query: SearchQuery): URLSearchParams {
  const p = new URLSearchParams();
  p.set("q", query.q.trim());
  if (query.instance_id) p.set("instance_id", query.instance_id);
  const f = query.filters;
  if (f.package) p.set("package", f.package);
  if (f.type) p.set("type", f.type);
  if (f.deprecated !== "any") p.set("deprecated", f.deprecated);
  if (f.extraction_status) p.set("extraction_status", f.extraction_status);
  const ticket = query.ticket?.trim();
  if (ticket) p.set("ticket", ticket);
  p.set("limit", String(query.limit ?? 50));
  p.set("offset", String(query.offset ?? 0));
  return p;
}

export function isMockInventory(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mockInventory") === "1";
}

const get = <T>(path: string): Promise<T> => request<T>("GET", path);

const enc = encodeURIComponent;

const realApi: InventoryApi = {
  listInstances: () => get("/api/instances"),
  listPackages: async (iid, ticket) => {
    // The API caps a page at 500: read all pages so large folders are not silently truncated.
    const t = ticketParam(ticket);
    const first = await get<Page<PackageOut>>(`/api/instances/${enc(iid)}/packages?limit=500&offset=0${t}`);
    const items = [...first.items];
    while (items.length < first.total) {
      const page = await get<Page<PackageOut>>(`/api/instances/${enc(iid)}/packages?limit=500&offset=${items.length}${t}`);
      if (!page.items.length) break;
      items.push(...page.items);
    }
    return { ...first, items };
  },
  packageTree: (iid, pkg, path, ticket) =>
    get(`/api/instances/${enc(iid)}/packages/${enc(pkg)}/tree?path=${enc(path)}${ticketParam(ticket)}`),
  packageTickets: (iid, pkg) => get(`/api/instances/${enc(iid)}/packages/${enc(pkg)}/tickets`),
  asset: (id) => get(`/api/assets/${enc(id)}`),
  search: (q) => get(`/api/search?${buildSearchParams(q)}`),
  problemAssets: (iid, pkg, limit) =>
    get(`/api/instances/${enc(iid)}/assets?with_errors=true&package=${enc(pkg)}&limit=${limit}&offset=0`),
  ticketAssets: (iid, ticket, limit, offset) =>
    get(`/api/instances/${enc(iid)}/assets?limit=${limit}&offset=${offset}${ticketParam(ticket)}`),
  assetTypes: (iid) => get(`/api/instances/${enc(iid)}/asset-types`),
  dependencies: (id, dir) => get(`/api/dependencies/assets/${enc(id)}/${dir}?depth=1`),
};

/** Resolved per call so `?mockInventory=1` works without a backend. */
export const inventoryApi: InventoryApi = new Proxy(realApi, {
  get: (target, prop: keyof InventoryApi) => (isMockInventory() ? mockInventoryApi[prop] : target[prop]),
});
