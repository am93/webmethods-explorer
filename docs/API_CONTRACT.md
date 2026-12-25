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
`InstanceOut {id,name,scan_config,created_at,updated_at}` - a local folder instance; `scan_config = {source:"folder", folder_path, packages_include?, packages_exclude?, analyze_code?, concurrency?}` (`concurrency`: whole number 1-16, default 4; 422 otherwise)
- `GET /instances` -> InstanceOut[] · `POST /instances` (InstanceIn = `{name, scan_config}`; 422 if `folder_path` is missing, not absolute or not a directory; a leading `~` is expanded and the expanded path is stored) · `PUT /instances/{id}` (same rules) · `DELETE /instances/{id}` (409 while a scan of the instance is queued or running)
- `POST /instances/{id}/test` -> `{ok:bool, steps:[{name,ok,detail}], error_category?:str}` (is the folder readable, how many packages)

## Packages / assets
- `GET /instances/{iid}/packages?ticket=` -> Page[PackageOut]; `PackageOut {id,name,version,enabled,description,asset_count,last_scanned_at,coverage:{assets_total,assets_with_dependency_errors,ratio}}`
- `GET /instances/{iid}/packages/{name}/tree?path=&ticket=` -> lazy one level: `{nodes:[{kind:"folder"|"asset"|"group", key, label, asset_type?, asset_id?, child_count?}]}`; folders = namespace path segments; top level of a package is grouped by nothing (namespace folders preserved).
- `GET /instances/{iid}/packages/{name}/tickets` -> `PackageTicketsOut {package, tickets:[{ticket, asset_count}]}`: the distinct change tickets of the package's non-removed assets, `asset_count` = how many of them carry the ticket; naturally sorted (prefix, then number: `XYZ-2` before `XYZ-10`); one grouped query. Takes no `ticket` filter: it always lists all of the package's tickets. 404 for an unknown instance or package (like `tree`); a package without tickets gives `tickets: []`.
- `ticket` (optional, max 64 chars; on packages, package tree, assets list and search): keep only what carries this ticket number (found in `node_comment`: the change lines, the team's own convention, not an IS format, or free-form tickets such as `TSK-1234`). Matched whole and case-insensitively (`xyz-1234` finds `XYZ-1234`, not `XYZ-12340`); removed assets are ignored; an unknown ticket gives an empty page, not an error. Packages: only those with at least one such asset (`asset_count`/`coverage` stay package-wide). Tree: at every level only the folders that lead to such assets and the assets themselves; folder `child_count` counts only those. Search/assets: added to the other filters and to the text query.
- `AssetOut {id,instance_id,package_name,qualified_name,namespace_path,name,asset_type,subtype,display_name,description,visibility,deprecated,version,tags,checksum,first_discovered_at,last_scanned_at,last_modified_at,extraction_status,extraction_error,references_error,dependents_error}`
- `GET /assets/{id}` -> AssetOut + `raw` · `GET /instances/{iid}/assets?package=&type=&ticket=&limit=&offset=` -> Page[AssetOut]
- `GET /search?q=&instance_id=&package=&type=&deprecated=&extraction_status=&ticket=&limit=&offset=` -> Page[AssetOut] (FTS5 + trigram fallback for substrings; ranks exact name first)
- `GET /instances/{iid}/asset-types` -> `[{asset_type,count}]`

## Dependencies / graph (`/api/dependencies`)
`DependencyOut {id,source_asset_id,target_asset_id|null,source_package,target_package|null,target_ref|null,relationship_type,discovery_method,evidence_source,confidence,resolution_status,extracted_at,evidence}`
- `GET /dependencies/assets/{id}/outgoing?depth=1` · `/incoming?depth=1` -> `{items:DependencyOut[], truncated:bool}`
- `GET /dependencies/unresolved?instance_id=&package=` -> Page[DependencyOut]
- `POST /dependencies/graph` body `GraphRequest`:
  ```
  { instance_id, level: "package"|"entity",
    seeds: [asset_id | package name | "ticket:<TICKET>"],  // entity ids for level=entity; package
                                           // names and/or ticket seeds for level=package (see below)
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
  Ticket seeds (level=package only): a seed `ticket:<TICKET>` stands for every package that holds a
  non-removed asset carrying that ticket number (found in `node_comment`: change lines, the team's own
  convention, not an IS format, or free-form tickets; matched whole and case-insensitively, `ticket:xyz-1234` finds
  `XYZ-1234`, never `XYZ-12340`). It can be mixed with plain package names. In a package seeded by a
  ticket only the entities with that ticket count as references: an edge counts only when each of its
  endpoints that lies in such a package is an entity with the ticket (a neighbour package's side is
  unrestricted unless it is itself ticket-seeded). This applies alike to the aggregated package edges
  and their `count`, to neighbour discovery, to `expand_packages` (only the ticketed entities are
  shown) and to `expand_related`. If the same package is also seeded by its plain name, the plain seed
  wins (no restriction). An unknown, empty, over-long (> 64 chars) or garbage ticket matches nothing:
  the graph is empty, never an error.
  Node ids: `pkg:<name>`, `asset:<asset_id>`, `unres:<hash of target_ref>`. Edge ids: `<source>-><target>:<relationship_type>`. No duplicate nodes/edges; cycles allowed.
- `POST /dependencies/impact` body `{asset_ids:[...], max_depth:int(default 5), max_nodes:int}` -> `{levels:[{depth,asset_ids:[...]}], assets:[AssetOut-lite], truncated}` (transitive INCOMING dependents).

## Scans (`/api/scans`) – Phase 3/7, not part of this batch

## Scans (`/api/scans`) – batch 2
`ScanOut {id,instance_id,kind:"full|incremental|package",status:"queued|running|succeeded|partial|failed|cancelled|interrupted",complete:bool,target_package,started_at,ended_at,duration_s,packages_scanned,assets_discovered,assets_updated,assets_unchanged,assets_removed,dependencies_discovered,unresolved_references,extraction_errors,api_errors,progress:{phase,packages_total,packages_done,current_package,in_progress?,activity?,concurrency?,timing?}|null}` (`timing`: seconds per phase + `files_opened`/`bytes_read`; optional)
- `POST /scans {instance_id,kind,package?}` -> 202 ScanOut; 409 if a scan is queued/running for that instance; 404 unknown instance.
- `GET /scans?instance_id=&limit=&offset=` -> Page[ScanOut] (newest first) · `GET /scans/{id}` · `POST /scans/{id}/cancel` (cooperative; 409 if finished) · `GET /scans/{id}/errors` -> Page[ScanErrorOut {id,package_name,asset_name,phase,category,message,created_at}] (empty for scans older than the 20 most recent of the instance; the scan's counters remain)
- Rules: only a scan with `complete=true` may set `removed_at`; failed/partial/cancelled scans never remove assets; unchanged checksum => skip refetch; at startup, scans left `running|queued` become `interrupted`.

## Export / settings / backup – batch 2
- `GET /export/{packages|assets|dependencies|unresolved|scans}.{csv|json}?instance_id=` (streaming, attachment headers; CSV must neutralise formula injection: prefix cells starting with `= + - @` with `'`)
- `POST /export/graph?format=json|graphml` body = GraphRequest -> file
- `GET/PUT /settings` -> `{scheduled_scan:{enabled,interval_minutes,kind}, data_dir, ...}` (only whitelisted keys)
- `POST /backup` -> `{file,size,created_at}` · `GET /backups` -> list · `POST /backup/restore {file}` stages restore applied at next startup (filename only, path-traversal safe; 400 for an unknown schema revision) · `GET /backup/restore` -> `{staged}` · `DELETE /backup/restore` -> `{staged:false}` cancels a staged restore

## Release check – ticket pool (`/api/instances/{iid}/ticket-pool`)
One pool of reference tickets (the tickets currently in a release) per instance, stored server-side, at most 200.
`PoolOut {tickets:[{ticket,asset_count,package_count}], total, max_tickets}` sorted by ticket; the counts are non-removed assets / distinct packages carrying the ticket (`0` = no assets found with that ticket; the UI warns).
- `GET` -> PoolOut · `PUT {tickets:[str]}` replaces the pool · `POST {tickets:[str]}` adds · `DELETE /{ticket}` removes one -> `204` (idempotent: an absent ticket is not an error). Unknown instance -> `404`.
- Entries are trimmed, upper-cased and de-duplicated; each must match `[A-Za-z][A-Za-z0-9]*-[0-9]{1,12}` (ASCII). Otherwise `422` with a message naming the first invalid entry; more than 200 distinct tickets -> `422`. Nothing is changed on error.
- Changes are state-changing requests and need the `X-Requested-With` header (see below). The pool is deleted with its instance.

## Release check (`GET /api/instances/{iid}/release-check?ticket=<NEW>`)
Read-only. Does the new ticket touch the packages/entities of the stored pool? Ticket validated like the pool
entries (blank/missing/invalid/longer than 200 chars -> `422`); unknown instance -> `404`.
`ReleaseCheckOut {ticket, pool:[str], summary, findings:[Finding], graph:{nodes:[GNode], edges:[GEdge]}, warnings:[str], truncated}`
- `pool` = the pool tickets the new ticket was compared against (the stored pool without the new ticket).
- Pool entity = non-removed asset carrying a pool ticket; pool package = package with at least one pool entity.
  Dependencies are rows of `dependency` with `target_asset_id` set (consumer `source` uses `target`); rows whose other
  end is removed are ignored; removed assets are excluded everywhere.
- `Finding {kind, severity, package, entity:{id,qualified_name,type,package,tickets}, other:{id,qualified_name,package,tickets}|null, pool_tickets:[str], relationship_type|null, direction:"uses"|"used_by"|null}`.
  `package`/`entity` = the new ticket's side; `tickets` = all tickets of that asset; sorted by severity, package,
  entity name, other name. Kinds (severity):
  - `shared_entity` (1): the entity carries the new ticket and a pool ticket; `other=null`; `pool_tickets` = its pool tickets.
  - `depends_on_pool_entity` / `used_by_pool_entity` (2): the new entity uses / is used by a pool entity; `pool_tickets` = the other's.
  - `depends_on_pool_package` / `used_by_pool_package` (3): same with a non-pool entity in a pool package; `pool_tickets` = that package's.
  - `shared_package` (4): a new entity (not a pool entity) in a pool package with no dependency finding; `other=null`.
  - One finding per entity pair, strongest kind wins (tie: `depends_on_*` before `used_by_*`); `relationship_type`
    is the alphabetically first one among that pair's rows of the winning kind. A dependency between two new-ticket entities counts only if one of them is a
    pool entity (`depends_on_pool_entity` if the target is, else `used_by_pool_entity`).
- `summary {shared_entity, depends_on_pool_entity, used_by_pool_entity, depends_on_pool_package, used_by_pool_package, shared_package, total, conflicting_pool_packages, new_ticket_entities, new_ticket_packages}`
  counts all findings (also when the list is truncated); `conflicting_pool_packages` = pool nodes in state `match`.
- `GNode {id:"pkg:<name>", package, role:"pool"|"new", state:"match"|"dimmed"|"new", pool_tickets, new_entity_count, finding_count}`:
  every pool package (`match` if a finding has an entity in it, else `dimmed`); a non-pool package of the new ticket
  only when it is on a dependency finding (`role/state "new"`). `finding_count` counts findings with either side in it.
- `GEdge {source, target, kind, count}` per package pair and kind: `depends_on_*` new -> pool package, `used_by_*` pool
  -> new package. No edges for `shared_*` and none inside one package (same-package dependencies are only listed).
- `findings` capped at 5000 (highest severity first) -> `truncated: true`. Dependency rows are read in chunks of 500 ids.
- `warnings` (exact texts): `"new ticket is part of the pool"`, `"the pool is empty"`, `"no assets carry <T>"`,
  `"<n> unresolved references of the new ticket were not checked"` (unresolved rows whose source has the new ticket),
  `"<n> unresolved or ambiguous references to the new ticket's entities were not checked"` (unresolved rows of other
  sources that name one), `"not fully analysed, so calls may be missing: <n> entities of the new ticket, <m> of the
  pool"` (extraction status not `ok`, or a references problem such as unanalysed Java; an entity on both sides counts
  as new), `"<n> entities linked to the new ticket could not be read, so their tickets are unknown"` (the other end of a
  dependency of the new ticket, neither new nor pool, with extraction status `error`; only with a non-empty pool).
  These cases still answer `200` with empty findings where applicable.

## Changes view – git (`/api/instances/{iid}/git/*`)
Read-only, GET only. The scanned folder (`scan_config.folder_path`) is read with dulwich (no git executable, nothing
under `.git` is ever written). Packages/entities come from git paths (rules: `backend/app/gitview/mapping.py`);
types and dependencies come from the **last scan**, not from the selected commit. Unknown instance -> `404`.
Errors: not a folder instance / folder not in a git repo / unsupported repo / missing objects -> `409`; unknown,
malformed or ambiguous revision, a range end not on the current branch, a bad cursor -> `422` (FastAPI's own query
validation is `422` too). `detail` is always a plain string. Incomplete diffs (shallow boundary, objects missing
inside the diff) answer `200` with `complete:false` and a warning.
`GitWarning {code, message}` codes: `shallow`, `partial`, `no_commits`, `head_unreadable`, `folder_not_in_head`, `history_truncated`,
`missing_objects`, `shallow_boundary`, `too_many_changes`, `too_many_entities`, `too_many_edges`, `range_not_linear`,
`no_scan`, `scan_may_be_stale` (HEAD's committer time is after the last full or incremental scan ended, or there is no
such scan; package and code-only scans do not count), and on status the error codes. `last_scan` is the newest finished
scan of any kind.
- `GET /status` -> `{is_repo, error:"not_folder_instance"|"not_a_repo"|"unsupported_repo"|null, message|null, prefix,
  head|null, branch|null, detached, shallow, partial, single_package|null, last_scan:{id,kind,status,ended_at}|null,
  warnings}`. Never an error for a missing repo: `is_repo:false` instead.
- `GET /commits?limit=200(1..1000)&offset=0&after=<sha>&q=&author=&since=&until=` -> `{items:[{sha, short, subject,
  body_first_line, author, date, parents:[sha], is_merge, touches_folder|null, shallow}], total, offset, limit,
  has_more, truncated, warnings}`. Every commit reachable from HEAD (merges included, other branches ignored),
  newest committer date first, never a parent before its child (topological). `q` = substring of the subject or the first
  body line (not the rest of the message) or a sha prefix (case-insensitive), `author` = name/e-mail substring, `since/until` = author date bounds; `after` = cursor.
  History is walked up to 50,000 commits (`truncated`).
- `GET /changes?to=<rev>[&from=<rev>]` (rev = `HEAD`, a full sha or a unique abbreviated sha, max 80 chars):
  `to` alone = that commit vs its first parent (a merge shows what it brought in; a root commit vs the empty tree).
  `from`+`to` = the selected commits older..newer, **both included**: base = first parent of the older one; the two
  may come in either order (ordered by branch position) and must both be on the current branch; if the older is
  not an ancestor of the newer, `range.linear=false` + warning `range_not_linear`. `from == to` = single commit.
  Response `ChangesOut`:
  `{range:{kind:"commit"|"range", from_sha|null, to_sha, base_sha|null, linear}, complete, truncated,
  packages:[{id:"pkg:<name>", name, changed:true, state:"added"|"modified"|"deleted", package_level_change,
  change_count (= entities + package-level files + renamed_away), entity_count, package_level_files, paths:[<=20], renamed_away:[qualified name], in_scan,
  removed_in_scan, entities:[entity id]}],
  entities:[{id:"ent:<package>/<qualified_name>", asset_id|null, asset_ids, package, qualified_name, name, type|null,
  state:"added"|"modified"|"deleted"|"renamed", renamed_from:{package,qualified_name}|null, in_scan, removed_in_scan,
  ghost, from_java, file_count, paths:[<=20]}],
  entity_edges:[{id:"<src>-><tgt>", source, target, relationship_types, count}],
  package_edges:[{id, source:"pkg:..", target:"pkg:..", count, relationship_types}], ghosts:[entity id],
  outside:{count, sample:[<=50]}, ignored_count, totals:{packages, entities, entities_returned, files},
  last_scan|null, warnings, limits:{max_entities, max_entity_edges, max_paths, max_outside_sample,
  max_changed_files}}`.
  - Entity edges = resolved `dependency` rows of the last scan whose source and target both belong to returned
    changed entities that are alive in the scan (`in_scan`), one edge per entity pair (`count` = rows); no
    self-loops. Ghosts that are not in the scan have no edges; an entity deleted in git but still alive in the last
    scan is a ghost too (`ghost:true`) and can have edges. Package edges = those **returned** entity edges between
    different packages (`count` = entity edges), so when the entity or edge caps cut the result they are computed
    from the cut list and can be fewer than for the full selection. Nothing else is drawn.
  - `ghost` = not alive in the last scan (`in_scan:false`), or deleted in the selection. `asset_id` only for alive assets.
  - Caps: 20,000 changed files per diff, 2,000 entities (sorted by package, qualified name; package counts stay
    complete), 10,000 entity edges -> `truncated:true` + warning.

## Application
- `GET /api/application` -> `{app:"webmethods-explorer", instance_id: str|null, can_shutdown: bool}`. `can_shutdown` is
  true only under the portable launcher and for a loopback client. `instance_id` is new on every start.
- `POST /api/application/shutdown` -> `202 {status:"stopping"}`: running scans are cancelled, then the process exits.
  `403` for a non-loopback client, `409` when not started by the portable launcher.

## Request guard (security)

Every request must have a loopback `Host` (`127.0.0.1`, `localhost`, `[::1]`); a foreign/`null` `Origin` gets `403`.
Every non-GET/HEAD/OPTIONS request under `/api` must send `X-Requested-With: wm-explorer` (else `403`). `/docs` and
`/redoc` are not served. `AssetDetail.raw.node` never contains secret-looking values or the `IRTNODE_PROPERTY` blob.
See `docs/SECURITY.md`.
