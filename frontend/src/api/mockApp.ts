import type { AppSettings, BackupInfo, InstanceIn, InstanceOut, Page, ScanKind, ScanOut } from "./managementTypes";

/** `?mockApp=1`: in-memory fake of instances / scans / settings / backups, installed at fetch level. */
export const isMockApp = () => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mockApp") === "1";

const now = () => new Date().toISOString();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const page = <T,>(items: T[]): Page<T> => ({ items, total: items.length, limit: 100, offset: 0 });

export function installMockApp(): void {
  let seq = 1;
  const instances: InstanceOut[] = [];
  const scans: (ScanOut & { _t0: number })[] = [];
  let settings: AppSettings = { scheduled_scan: { enabled: false, interval_minutes: 60, kind: "incremental" }, data_dir: "~/.wm-explorer" };
  const backups: BackupInfo[] = [];
  const SCAN_MS = 9000;

  const view = (s: ScanOut & { _t0: number }): ScanOut => {
    if (s.status === "running") {
      const f = Math.min(1, (Date.now() - s._t0) / SCAN_MS);
      const total = 8;
      const done = Math.floor(f * total);
      if (f >= 1) {
        Object.assign(s, { status: "partial", complete: false, ended_at: now(), duration_s: SCAN_MS / 1000, progress: null,
          packages_scanned: total, assets_discovered: 120, assets_updated: 14, assets_unchanged: 90, dependencies_discovered: 260, unresolved_references: 7, extraction_errors: 2, api_errors: 1 });
      } else {
        s.progress = { phase: "extracting", packages_total: total, packages_done: done, current_package: `Package${done + 1}` };
        s.packages_scanned = done;
        s.assets_discovered = done * 15;
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { _t0, ...out } = s;
    return out;
  };

  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.pathname;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    await new Promise((r) => setTimeout(r, 120));

    if (path === "/api/instances" && method === "GET") return json(instances);
    if (path === "/api/instances" && method === "POST") {
      const b = body as unknown as InstanceIn;
      if (b.host === "nokeyring" && b.password) return json({ detail: "No OS keyring available" }, 503);
      const i: InstanceOut = { id: `inst-${seq++}`, name: b.name, host: b.host, port: b.port, protocol: b.protocol, username: b.username,
        has_credentials: !!b.password, verify_tls: b.verify_tls, ca_bundle_path: b.ca_bundle_path, timeout_s: b.timeout_s, scan_config: b.scan_config, created_at: now(), updated_at: now() };
      instances.push(i);
      return json(i, 201);
    }
    let m = path.match(/^\/api\/instances\/([^/]+)(\/test)?$/);
    if (m) {
      const idx = instances.findIndex((i) => i.id === m![1]);
      if (idx < 0) return json({ detail: "Unknown instance" }, 404);
      if (m[2] && method === "POST") {
        const host = instances[idx].host;
        if (host.includes("bad")) {
          return json({ ok: false, steps: [{ name: "DNS lookup", ok: true, detail: "10.0.0.5" }, { name: "TLS handshake", ok: false, detail: "certificate verify failed" }], error_category: "tls" });
        }
        return json({ ok: true, steps: [{ name: "DNS lookup", ok: true, detail: "10.0.0.5" }, { name: "Connect", ok: true, detail: "12 ms" }, { name: "Authenticate", ok: true, detail: "Administrator" }, { name: "List packages", ok: true, detail: "42 packages" }], server_version: "11.1.0" });
      }
      if (method === "PUT") {
        const b = body as unknown as InstanceIn;
        instances[idx] = { ...instances[idx], ...b, has_credentials: instances[idx].has_credentials || !!b.password, updated_at: now() } as InstanceOut;
        return json(instances[idx]);
      }
      if (method === "DELETE") { instances.splice(idx, 1); return new Response(null, { status: 204 }); }
    }
    m = path.match(/^\/api\/instances\/([^/]+)\/(packages|asset-types)$/);
    if (m) return m[2] === "packages" ? json(page([])) : json([]);

    if (path === "/api/scans" && method === "POST") {
      const b = body as { instance_id: string; kind: ScanKind; package?: string };
      if (!instances.some((i) => i.id === b.instance_id)) return json({ detail: "Unknown instance" }, 404);
      if (scans.some((s) => s.instance_id === b.instance_id && view(s) && (s.status === "running" || s.status === "queued"))) return json({ detail: "A scan is already running" }, 409);
      const s: ScanOut & { _t0: number } = { id: `scan-${seq++}`, instance_id: b.instance_id, kind: b.kind, status: "running", complete: false, target_package: b.package ?? null,
        started_at: now(), ended_at: null, duration_s: null, packages_scanned: 0, assets_discovered: 0, assets_updated: 0, assets_unchanged: 0, assets_removed: 0,
        dependencies_discovered: 0, unresolved_references: 0, extraction_errors: 0, api_errors: 0, progress: { phase: "listing", packages_total: 8, packages_done: 0, current_package: null }, _t0: Date.now() };
      scans.unshift(s);
      return json(view(s), 202);
    }
    if (path === "/api/scans" && method === "GET") {
      const iid = url.searchParams.get("instance_id");
      return json(page(scans.filter((s) => !iid || s.instance_id === iid).map(view)));
    }
    m = path.match(/^\/api\/scans\/([^/]+)(\/cancel|\/errors)?$/);
    if (m) {
      const s = scans.find((x) => x.id === m![1]);
      if (!s) return json({ detail: "Unknown scan" }, 404);
      if (m[2] === "/errors") {
        const all = Array.from({ length: 3 }, (_, i) => ({ id: `e${i}`, package_name: "WmPackage", asset_name: `service${i}`, phase: "extraction", category: "api", message: "HTTP 500 from server", created_at: now() }));
        return json({ items: all, total: all.length, limit: 20, offset: 0 });
      }
      view(s);
      if (m[2] === "/cancel") {
        if (s.status !== "running" && s.status !== "queued") return json({ detail: "Scan already finished" }, 409);
        Object.assign(s, { status: "cancelled", ended_at: now(), progress: null });
      }
      return json(view(s));
    }
    if (path === "/api/settings") {
      if (method === "PUT") settings = { ...settings, scheduled_scan: (body as { scheduled_scan: AppSettings["scheduled_scan"] }).scheduled_scan };
      return json(settings);
    }
    if (path === "/api/backup" && method === "POST") {
      const b = { file: `backup-${backups.length + 1}.db`, size: 524288, created_at: now() };
      backups.unshift(b);
      return json(b);
    }
    if (path === "/api/backups") return json(backups);
    if (path === "/api/backup/restore") return json({ staged: true });
    return real(input, init);
  };
}
