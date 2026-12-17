# webMethods Explorer – Architecture & Plan

Status legend: **[V]** verified against IBM docs, **[U]** uncertain – must be
verified against a real IS 11.1 / its `/admin/swagger/integrationServer` before
relying on it. Phase 2 starts with fetching that OpenAPI document and capturing
real responses as test fixtures. Nothing marked [U] is treated as fact in code;
each sits behind a connector method that can be corrected in one place.

## 1. Proposed architecture

One Python process, one SQLite file, one static SPA served by the same process.

```
Browser (React SPA, React Flow + ELK)
   │  /api/*  (JSON)         / (static dist, SPA fallback)
┌──▼───────────────────────────────────────────────┐
│ FastAPI app (uvicorn, 127.0.0.1)                  │
│  api/        thin routers, Pydantic models        │
│  services/   scan_service, cache_service, export  │
│  scanner/    is_connector (HTTPX) + scanners      │
│  dependencies/ resolver, graph_builder, analyzers │
│  database/   SQLAlchemy 2 models, repository      │
│  portable/   paths, startup, shutdown             │
└───────────────┬──────────────────────────────────┘
                │ SQLite (WAL, FTS5)      HTTPX (read-only)
          data/webmethods_explorer.db  ──►  Integration Server(s)
```

Rules: API layer never talks to IS or builds SQL directly; scanners never import
API code; the connector exposes only read operations (GET, or POST to services
verified read-only) and is the single place IS paths are written.
Scans run as asyncio tasks owned by a `ScanManager` (one per instance, bounded
concurrency via semaphore, cooperative cancellation, state persisted in `scan`).
Blocking SQLite work runs via sync sessions in a thread executor.

## 2. Database schema (SQLite, SQLAlchemy 2, Alembic)

All server-scoped rows carry `instance_id`.

| Table | Key columns |
|---|---|
| `integration_server_instance` | id, name (uniq), host, port, protocol, username, credential_ref (keyring ref, never the password), verify_tls, ca_bundle_path, timeout_s, scan_config JSON |
| `package` | id, instance_id, name, version, enabled, description, raw JSON, first_seen_at, last_scanned_at, removed_at; uniq(instance_id,name) |
| `asset` | id, instance_id, package_id, package_name, qualified_name (`ns.folder:name`), namespace_path, asset_type, subtype, display_name, description, visibility, deprecated, version, tags JSON, source JSON, raw JSON, checksum, first_discovered_at, last_scanned_at, last_modified_at (nullable), extraction_status, extraction_error, references_error, dependents_error, removed_at; uniq(instance_id,package_name,qualified_name,asset_type) |
| `dependency` | id, instance_id, source_asset_id, target_asset_id (NULL if unresolved), source_package, target_package, target_ref (raw text), relationship_type, discovery_method, evidence_source, confidence, resolution_status, extracted_at, evidence JSON, scan_id |
| `scan` | id, instance_id, kind (full/incremental/package), status, started/ended_at, counters (packages, discovered, updated, unchanged, removed, deps, unresolved, extraction_errors, api_errors), complete (bool: only complete scans may mark removals) |
| `scan_error` | id, scan_id, package_name, asset_name, phase, category (api/extraction/permission/timeout), message |
| `asset_snapshot` | id, asset_id, scan_id, checksum, raw JSON, captured_at |
| `application_settings` | key, value JSON |
| `asset_fts` | FTS5 virtual table (name, qualified_name, description, package) + trigram table when SQLite supports it (3.54 here does) |

Identity: asset PK is a surrogate; natural key is the 4-tuple above, so identical
names in different packages/instances never collide. Removal = `removed_at`
set only by a scan with `complete=true`. Each scan commits per package inside a
transaction; a failed scan leaves the previous inventory untouched.

## 3. Integration Server discovery strategy

Per the brief, only documented interfaces; nothing invented.

1. **Connectivity/auth** – HTTP Basic against `GET /admin/package` or the
   Swagger doc `GET /admin/swagger/integrationServer` [U: exact auth/ACL].
2. **Packages** – `GET /admin/package?expand=true`, `GET /admin/package/{name}` [U: field names].
3. **Asset types** – `GET /admin/assettype` [U]; feeds the asset-type registry so unknown types are stored, not dropped.
4. **Assets per package** – primary: `pub.assets:getPackageAssets` (WmPublic) which
   the brief says returns references/dependents plus `referencesError` /
   `dependentsError` [U: invocation path `/invoke/pub.assets/getPackageAssets`, params, whether POST is required]. Fallback: `GET /admin/asset`, `GET /admin/node`, `POST /admin/package/{p}/asset` [U].
5. **Change detection** – `pub.assets:getChecksums` [U]; unchanged checksum ⇒ skip re-fetch.
6. **Adapters** – WmART `pub.art.*` list services (connections, listeners, services, notifications) [U: availability depends on installed adapters].
7. **Cross-package** – `GET /admin/package/{p}/dependent/asset`, `pub.assets:getAssetsFromDependentPackages` [U].
8. **Optional** – read-only filesystem enrichment, off by default.

A `docs/PERMISSIONS.md` is produced in Phase 2 from what is actually observed
(ACLs per endpoint). Services invoked over POST are listed with a read-only
justification; an allow-list in the connector rejects anything else.

## 4. Dependency model

Direction `CONSUMER → DEPENDENCY`. Each edge stores source, target (nullable),
source/target package, `relationship_type`, `discovery_method`
(`server_reported | static | inferred`), `evidence_source`, `confidence`
(`server_reported | static | inferred | unresolved`), `resolution_status`
(`resolved | unresolved | error`), extracted_at, evidence JSON.
Server "dependents" lists are inverted into the same direction and de-duplicated
on (source, target, type). An empty list never means "no dependencies":
coverage = assets with no `references_error`/`dependents_error` ÷ assets, shown
per package and per scan. Dynamic invocation/reflection is documented as out of scope.
Graph building = backend BFS with depth/limit caps, package aggregation done in SQL.

## 5. Frontend component architecture

`Layout/` (resizable 3-pane shell, toolbar, about dialog) · `PackageTree/`
(virtualized lazy tree, grouping by type, multi-select, context menu) ·
`Search/` (debounced FTS, filters) · `DependencyGraph/` (React Flow canvas,
custom nodes per type, package-group node, ELK layout worker, filter bar,
legend, coverage indicator) · `EntityDetails/` · `api/` (typed client, TanStack
Query) · state: a small Zustand store for selection + graph (nodes/edges
keyed by id → no duplicates). Graph data is fetched per expansion, never in bulk.

## 6. Portable packaging

PyInstaller one-folder; Vite `dist` bundled as `static/`; Alembic scripts bundled.
Persistent dirs (`config/ data/ logs/ backups/`) resolve next to the executable
(or `WM_EXPLORER_HOME`), never `sys._MEIPASS`. Startup: resolve dirs → migrate →
pick free port from 8000 → bind 127.0.0.1 → open browser → serve; SIGINT/SIGTERM
/Ctrl-C shut down uvicorn cleanly. Native runners only (windows-latest, ubuntu-latest);
the release job smoke-tests the built binary (health endpoint, DB created, restart persistence, path with spaces).

## 7. Milestones

Phases 1–9 as in the brief. Phase 1 (this commit): repo skeleton, FastAPI +
portable paths + SQLite/Alembic with the full schema, health/version API,
React/Vite/Tailwind three-pane shell, tests, `tests.yml`.
