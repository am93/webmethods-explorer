# API contract (shared by backend and frontend workstreams)

All JSON, prefix `/api`. IDs are opaque strings. Paginated lists return
`{ "items": [...], "total": int, "limit": int, "offset": int }` (default limit 100, max 500).
Direction convention everywhere: CONSUMER -> DEPENDENCY (`source` uses `target`).
Credentials are never returned.

## Enums
- `confidence`: `server_reported | static | inferred | unresolved`
- `resolution_status`: `resolved | unresolved | error`
- `extraction_status`: `ok | partial | error`
- `relationship_type`: free string, default `references` (others e.g. `package_dependency`, `invokes`, `uses_document`)

## Instances (`/api/instances`)
`InstanceOut {id,name,host,port,protocol,username,has_credentials:bool,verify_tls,ca_bundle_path,timeout_s,scan_config,created_at,updated_at}`
- `GET /instances` -> InstanceOut[] · `POST /instances` (InstanceIn = InstanceOut minus id/has_credentials/timestamps + optional `password`) · `PUT /instances/{id}` · `DELETE /instances/{id}`
- `POST /instances/{id}/test` -> `{ok:bool, steps:[{name,ok,detail}], server_version?:str, error_category?: "auth|permission|timeout|tls|network|http|other"}`

## Packages / assets
- `GET /instances/{iid}/packages` -> Page[PackageOut]; `PackageOut {id,name,version,enabled,description,asset_count,last_scanned_at,coverage:{assets_total,assets_with_dependency_errors,ratio}}`
- `GET /instances/{iid}/packages/{name}/tree?path=` -> lazy one level: `{nodes:[{kind:"folder"|"asset"|"group", key, label, asset_type?, asset_id?, child_count?}]}`; folders = namespace path segments; top level of a package is grouped by nothing (namespace folders preserved).
- `AssetOut {id,instance_id,package_name,qualified_name,namespace_path,name,asset_type,subtype,display_name,description,visibility,deprecated,version,tags,checksum,first_discovered_at,last_scanned_at,last_modified_at,extraction_status,extraction_error,references_error,dependents_error}`
- `GET /assets/{id}` -> AssetOut + `raw` · `GET /instances/{iid}/assets?package=&type=&limit=&offset=` -> Page[AssetOut]
- `GET /search?q=&instance_id=&package=&type=&deprecated=&extraction_status=&limit=&offset=` -> Page[AssetOut] (FTS5 + trigram fallback for substrings; ranks exact name first)
- `GET /instances/{iid}/asset-types` -> `[{asset_type,count}]`

## Dependencies / graph (`/api/dependencies`)
`DependencyOut {id,source_asset_id,target_asset_id|null,source_package,target_package|null,target_ref|null,relationship_type,discovery_method,evidence_source,confidence,resolution_status,extracted_at,evidence}`
- `GET /dependencies/assets/{id}/outgoing?depth=1` · `/incoming?depth=1` -> `{items:DependencyOut[], truncated:bool}`
- `GET /dependencies/unresolved?instance_id=&package=` -> Page[DependencyOut]
- `POST /dependencies/graph` body `GraphRequest`:
  ```
  { instance_id, level: "package"|"entity",
    seeds: [asset_id | package name],      // entity ids for level=entity, package names for level=package
    direction: "outgoing"|"incoming"|"both", depth: int (1..10, default 1),
    expand_packages: [name],               // packages shown as expanded (their assets as nodes)
    filters: { asset_types?:[], packages?:[], relationship_types?:[], discovery_methods?:[],
               confidences?:[], resolution_statuses?:[] },
    max_nodes: int (default 300) }
  ```
  -> `GraphResponse`:
  ```
  { nodes: [{ id, kind:"package"|"asset"|"unresolved", label, package, asset_type?, asset_id?,
              expandable: bool, expanded: bool, extraction_status?, coverage?:float }],
    edges: [{ id, source, target, relationship_type, confidence, resolution_status,
              discovery_methods:[...], count: int /*aggregated edges*/, has_error: bool }],
    truncated: bool, stats: {nodes,edges,unresolved} }
  ```
  Node ids: `pkg:<name>`, `asset:<asset_id>`, `unres:<hash of target_ref>`. Edge ids: `<source>-><target>:<relationship_type>`. No duplicate nodes/edges; cycles allowed.
- `POST /dependencies/impact` body `{asset_ids:[...], max_depth:int(default 5), max_nodes:int}` -> `{levels:[{depth,asset_ids:[...]}], assets:[AssetOut-lite], truncated}` (transitive INCOMING dependents).

## Scans (`/api/scans`) – Phase 3/7, not part of this batch
