import { request } from "./http";
import type { ChangesQuery, CommitQuery, GitApi } from "./gitTypes";
import { mockGitApi } from "../components/Changes/mockGit";

/**
 * `?mockGit=1`: a canned repository (commits with a merge, changes with ghosts, a rename and edges), so the Changes
 * view works without a backend. `?mockGit=norepo` and `?mockGit=noscan` show the empty states.
 */
export function mockGitMode(): string | null {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get("mockGit");
  return v === null || v === "0" ? null : v;
}
export const isMockGit = () => mockGitMode() !== null;

const base = (iid: string) => `/api/instances/${encodeURIComponent(iid)}/git`;

/** `?a=1&b=2` from the defined, non-empty values ("" when none). */
function qs(params: Record<string, string | number | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const realGitApi: GitApi = {
  status: (iid) => request("GET", `${base(iid)}/status`),
  commits: (iid, q: CommitQuery = {}) =>
    request("GET", `${base(iid)}/commits${qs({ limit: q.limit, offset: q.offset, after: q.after, q: q.q, author: q.author, since: q.since, until: q.until })}`),
  changes: (iid, q: ChangesQuery) => request("GET", `${base(iid)}/changes${qs({ from: q.from, to: q.to })}`),
};

/** Resolved per call so `?mockGit=1` works without a backend. */
export const gitApi: GitApi = new Proxy(realGitApi, {
  get: (target, prop: keyof GitApi) => (isMockGit() ? mockGitApi[prop] : target[prop]),
});
