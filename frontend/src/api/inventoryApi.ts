import type { InventoryApi, SearchQuery } from "./inventoryTypes";
import { mockInventoryApi } from "../components/PackageTree/mockInventory";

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
  p.set("limit", String(query.limit ?? 50));
  p.set("offset", String(query.offset ?? 0));
  return p;
}

export function isMockInventory(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mockInventory") === "1";
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

const enc = encodeURIComponent;

const realApi: InventoryApi = {
  listInstances: () => get("/api/instances"),
  listPackages: (iid) => get(`/api/instances/${enc(iid)}/packages?limit=500`),
  packageTree: (iid, pkg, path) =>
    get(`/api/instances/${enc(iid)}/packages/${enc(pkg)}/tree?path=${enc(path)}`),
  asset: (id) => get(`/api/assets/${enc(id)}`),
  search: (q) => get(`/api/search?${buildSearchParams(q)}`),
  assetTypes: (iid) => get(`/api/instances/${enc(iid)}/asset-types`),
  packageAssets: (iid, pkg, limit) =>
    get(`/api/instances/${enc(iid)}/assets?package=${enc(pkg)}&limit=${limit}`),
  dependencies: (id, dir) => get(`/api/dependencies/assets/${enc(id)}/${dir}?depth=1`),
};

/** Resolved per call so `?mockInventory=1` works without a backend. */
export const inventoryApi: InventoryApi = new Proxy(realApi, {
  get: (target, prop: keyof InventoryApi) => (isMockInventory() ? mockInventoryApi[prop] : target[prop]),
});
