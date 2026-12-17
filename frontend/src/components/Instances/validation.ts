import type { InstanceIn, InstanceOut } from "../../api/managementTypes";

export interface InstanceDraft {
  name: string;
  source: "is" | "fixture";
  protocol: "http" | "https";
  host: string;
  port: string;
  username: string;
  /** Write-only; cleared as soon as the form is submitted. */
  password: string;
  credentialEnv: string;
  verifyTls: boolean;
  caBundlePath: string;
  timeoutS: string;
  fixtureDir: string;
  /** scan_config of the instance being edited, preserved when not a fixture. */
  baseScanConfig: Record<string, unknown> | null;
}

export const FIXTURE_HOST = "fixture.local";

export function emptyDraft(): InstanceDraft {
  return {
    name: "", source: "is", protocol: "http", host: "", port: "5555", username: "Administrator", password: "",
    credentialEnv: "", verifyTls: true, caBundlePath: "", timeoutS: "30", fixtureDir: "", baseScanConfig: null,
  };
}

export function draftFromInstance(i: InstanceOut): InstanceDraft {
  const cfg = i.scan_config;
  const fixture = cfg?.source === "fixture";
  return {
    ...emptyDraft(),
    name: i.name,
    source: fixture ? "fixture" : "is",
    protocol: i.protocol === "https" ? "https" : "http",
    host: i.host,
    port: String(i.port),
    username: i.username,
    verifyTls: i.verify_tls,
    caBundlePath: i.ca_bundle_path ?? "",
    timeoutS: String(i.timeout_s),
    fixtureDir: fixture && typeof cfg?.fixture_dir === "string" ? cfg.fixture_dir : "",
    baseScanConfig: fixture ? null : cfg,
  };
}

export type DraftErrors = Partial<Record<keyof InstanceDraft, string>>;

const isInt = (s: string) => /^\d+$/.test(s.trim());

/** Mirrors the server-side rules so users get immediate feedback. */
export function validateDraft(d: InstanceDraft, ctx: { editing: boolean }): DraftErrors {
  const e: DraftErrors = {};
  if (!d.name.trim()) e.name = "Name is required";
  if (d.source === "fixture") {
    if (!d.fixtureDir.trim()) e.fixtureDir = "Fixture directory is required";
    return e;
  }
  const host = d.host.trim();
  if (!host) e.host = "Host is required";
  else if (/[\s/]/.test(host) || host.includes("://")) e.host = "Enter a bare host name or IP (no scheme, path or spaces)";
  if (!isInt(d.port) || Number(d.port) < 1 || Number(d.port) > 65535) e.port = "Port must be between 1 and 65535";
  if (!d.username.trim()) e.username = "Username is required";
  if (!ctx.editing && !d.password && !d.credentialEnv.trim()) e.password = "Password is required (or set a credential environment variable)";
  if (d.credentialEnv.trim() && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(d.credentialEnv.trim())) e.credentialEnv = "Not a valid environment variable name";
  const t = Number(d.timeoutS);
  if (!isInt(d.timeoutS) || t < 1 || t > 3600) e.timeoutS = "Timeout must be 1-3600 seconds";
  return e;
}

export function toPayload(d: InstanceDraft): InstanceIn {
  if (d.source === "fixture") {
    return {
      name: d.name.trim(), host: FIXTURE_HOST, port: 5555, protocol: "http", username: "fixture", verify_tls: true,
      ca_bundle_path: null, timeout_s: 30, scan_config: { source: "fixture", fixture_dir: d.fixtureDir.trim() },
    };
  }
  const body: InstanceIn = {
    name: d.name.trim(), host: d.host.trim(), port: Number(d.port), protocol: d.protocol, username: d.username.trim(),
    verify_tls: d.verifyTls, ca_bundle_path: d.caBundlePath.trim() || null, timeout_s: Number(d.timeoutS),
    scan_config: d.baseScanConfig ?? {},
  };
  if (d.credentialEnv.trim()) body.credential_env = d.credentialEnv.trim();
  else if (d.password) body.password = d.password;
  return body;
}
