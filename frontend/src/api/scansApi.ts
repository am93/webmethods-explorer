import { enc, request } from "./http";
import type { Page, ScanErrorOut, ScanKind, ScanOut } from "./managementTypes";

export const scansApi = {
  list: (instanceId: string | null, limit = 25, offset = 0) => {
    const p = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (instanceId) p.set("instance_id", instanceId);
    return request<Page<ScanOut>>("GET", `/api/scans?${p}`);
  },
  get: (id: string) => request<ScanOut>("GET", `/api/scans/${enc(id)}`),
  start: (instance_id: string, kind: ScanKind, pkg?: string) =>
    request<ScanOut>("POST", "/api/scans", { instance_id, kind, ...(kind === "package" ? { package: pkg } : {}) }),
  cancel: (id: string) => request<ScanOut>("POST", `/api/scans/${enc(id)}/cancel`),
  errors: (id: string, limit = 20, offset = 0) =>
    request<Page<ScanErrorOut>>("GET", `/api/scans/${enc(id)}/errors?limit=${limit}&offset=${offset}`),
};
