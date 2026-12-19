import { enc, request } from "./http";
import type { ReleaseApi } from "./releaseTypes";
import { mockReleaseApi } from "../components/ReleaseCheck/mockRelease";

/** `?mockRelease=1`: an in-memory pool and canned check results, so the view works without a backend. */
export function isMockRelease(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mockRelease") === "1";
}

const base = (iid: string) => `/api/instances/${enc(iid)}`;

export const realReleaseApi: ReleaseApi = {
  getPool: (iid) => request("GET", `${base(iid)}/ticket-pool`),
  replacePool: (iid, tickets) => request("PUT", `${base(iid)}/ticket-pool`, { tickets }),
  addToPool: (iid, tickets) => request("POST", `${base(iid)}/ticket-pool`, { tickets }),
  removeFromPool: async (iid, ticket) => {
    await request<undefined>("DELETE", `${base(iid)}/ticket-pool/${enc(ticket)}`);
  },
  check: (iid, ticket) => request("GET", `${base(iid)}/release-check?ticket=${enc(ticket)}`),
};

/** Resolved per call so `?mockRelease=1` works without a backend. */
export const releaseApi: ReleaseApi = new Proxy(realReleaseApi, {
  get: (target, prop: keyof ReleaseApi) => (isMockRelease() ? mockReleaseApi[prop] : target[prop]),
});
