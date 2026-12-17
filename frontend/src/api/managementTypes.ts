import type { InstanceOut } from "./inventoryTypes";

export type { InstanceOut };

export interface InstanceIn {
  name: string;
  host: string;
  port: number;
  protocol: "http" | "https";
  username: string;
  verify_tls: boolean;
  ca_bundle_path: string | null;
  timeout_s: number;
  scan_config: Record<string, unknown> | null;
  /** Write-only. Never returned by the API and never kept by the UI. */
  password?: string;
  /** Fallback when the OS keyring is unavailable (API answers 503): name of an env var holding the password. */
  credential_env?: string;
}

export type ErrorCategory = "auth" | "permission" | "timeout" | "tls" | "network" | "http" | "other";

export interface TestStep {
  name: string;
  ok: boolean;
  detail: string;
}

export interface TestResult {
  ok: boolean;
  steps: TestStep[];
  server_version?: string;
  error_category?: ErrorCategory;
}

export type ScanKind = "full" | "incremental" | "package";
export type ScanStatus = "queued" | "running" | "succeeded" | "partial" | "failed" | "cancelled" | "interrupted";

export interface ScanProgress {
  phase: string;
  packages_total: number;
  packages_done: number;
  current_package: string | null;
  activity?: string | null;
  in_progress?: string[];
  updated_at?: string | null;
}

export interface ScanOut {
  id: string;
  instance_id: string;
  kind: ScanKind;
  status: ScanStatus;
  complete: boolean;
  target_package: string | null;
  started_at: string | null;
  ended_at: string | null;
  duration_s: number | null;
  packages_scanned: number;
  assets_discovered: number;
  assets_updated: number;
  assets_unchanged: number;
  assets_removed: number;
  dependencies_discovered: number;
  unresolved_references: number;
  extraction_errors: number;
  api_errors: number;
  progress: ScanProgress | null;
}

export interface ScanErrorOut {
  id: string;
  package_name: string | null;
  asset_name: string | null;
  phase: string;
  category: string;
  message: string;
  created_at: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface AppSettings {
  scheduled_scan: { enabled: boolean; interval_minutes: number; kind: "full" | "incremental" };
  data_dir?: string;
  [key: string]: unknown;
}

export interface BackupInfo {
  file: string;
  size: number;
  created_at: string;
}
