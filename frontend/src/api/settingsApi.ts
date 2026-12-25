import { enc, request } from "./http";
import type { AppSettings, BackupInfo } from "./managementTypes";

export const EXPORT_KINDS = ["packages", "assets", "dependencies", "unresolved", "scans"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export function exportUrl(kind: ExportKind, format: "csv" | "json", instanceId: string | null): string {
  return `/api/export/${kind}.${format}${instanceId ? `?instance_id=${enc(instanceId)}` : ""}`;
}

export const settingsApi = {
  get: () => request<AppSettings>("GET", "/api/settings"),
  put: (scheduled_scan: AppSettings["scheduled_scan"]) => request<AppSettings>("PUT", "/api/settings", { scheduled_scan }),
  backup: () => request<BackupInfo>("POST", "/api/backup"),
  backups: async (): Promise<BackupInfo[]> => {
    const r = await request<BackupInfo[] | { items: BackupInfo[] }>("GET", "/api/backups");
    return Array.isArray(r) ? r : (r?.items ?? []);
  },
  restore: (file: string) => request<unknown>("POST", "/api/backup/restore", { file }),
  restoreStatus: () => request<{ staged?: boolean }>("GET", "/api/backup/restore"),
  cancelRestore: () => request<unknown>("DELETE", "/api/backup/restore"),
};
