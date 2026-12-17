# Integration Server 11.1 API notes

> UPDATE 2026-12-17: see docs/IS_API_VERIFICATION.md - paths for package/asset/assettype/node/dependent-asset and `expand=true` are now VERIFIED against IBM 11.1 docs; `POST /admin/package/{p}/asset` IS documented ("Retrieves all the assets in a package") and is the correct asset listing; `GET /admin/asset` has undocumented params. Status columns below are older.

Honesty statement: while building the connector, the IBM/Software AG documentation hosts
could not be fetched (older `documentation.softwareag.com` pages returned 404,
`docs.webmethods.io` did not resolve from the build environment). Only web-search result
snippets were available. Therefore **nothing below is VERIFIED against a primary page or a
real server**, except where marked "snippet". Phase 2 must fetch
`GET /admin/swagger/integrationServer` from a real IS 11.1 and correct the connector table
`OPERATIONS` in `backend/app/scanner/is_connector.py` (the only place IS paths are written).

Status: VERIFIED = confirmed on a cited doc page. SNIPPET = seen only in a search-result
summary of the cited page (not independently read). UNVERIFIED = taken from
docs/ARCHITECTURE.md plan or general knowledge.

| Operation | Method / path | Params | Response shape | Permission/ACL | Status |
|---|---|---|---|---|---|
| Swagger doc | GET `/admin/swagger/integrationServer` (generic form `GET /admin/swagger/{productName}`; `GET /admin/swagger` lists all) | none | OpenAPI/Swagger JSON | unknown | SNIPPET: https://docs.webmethods.io/on-premises/webmethods-integration-server/en/11.1.0/webhelp/pie-webhelp/to-admin_api_18.html (Administrator API Operations) |
| List packages | GET `/admin/package` | `expand=true` (assumed) | unknown | unknown | UNVERIFIED |
| Get package | GET `/admin/package/{p}` | - | unknown | unknown | UNVERIFIED |
| Asset types | GET `/admin/assettype` | - | unknown | unknown | UNVERIFIED |
| Assets | GET `/admin/asset` | unknown | unknown | unknown | UNVERIFIED |
| Nodes | GET `/admin/node` | unknown | unknown | unknown | UNVERIFIED |
| Package dependent assets | GET `/admin/package/{p}/dependent/asset` | - | unknown | unknown | UNVERIFIED |
| Package asset POST | POST `/admin/package/{p}/asset` | - | - | - | UNVERIFIED and **not implemented**: a POST on an asset collection may create/mutate; excluded from the allow-list. |
| pub.assets:getAssetInfo | POST `/invoke/pub.assets/getAssetInfo` (path format and verb assumed) | unknown | unknown | unknown (service ACL) | Service existence SNIPPET: IBM 11.1 release notes https://docs.webmethods.io/on-premises/webmethods-integration-server/en/11.1.0/readme/readme/service-changes_2.html ("new in 11.1"); rest UNVERIFIED |
| pub.assets:getAssetsFromDependentPackages | same pattern | unknown | unknown | unknown | as above |
| pub.assets:getPackageAssetsWithFilter | same pattern | unknown | unknown | unknown | as above (listed in the same 11.1 notes) |
| pub.assets:getChecksums | same pattern | unknown | unknown | unknown | Existence SNIPPET: Assets folder pages on documentation.softwareag.com (10.x); rest UNVERIFIED. Docs snippet: requires package enabled and loaded. |
| pub.assets:getHostedAPIs | same pattern | unknown | unknown | unknown | Existence SNIPPET (same Assets folder listing) |
| pub.assets:getPackageAssets | - | - | - | - | **Not found** in any doc result; may not exist in 11.1. Not registered. `getPackageAssetsWithFilter` is the documented candidate. |
| pub.assets:getGlobalVariableWithDependents | - | - | - | - | Not found; not registered. |
| pub.art.* list services | - | - | - | - | Not researched successfully; not registered. |

## Connector assumptions (each commented in code)
* Basic auth on `/admin/*` and `/invoke/*`.
* `server_version` in the test result is read from Swagger `info.version` if it is a string; whether that equals the IS product version is unverified.
* Built-in service invokes are disabled by default (`enable_unverified_invokes=False`) because read-only behaviour has not been confirmed; the service input names are caller-supplied pass-through.
* Response models are intentionally generic (`ISResult.data` = parsed JSON, `raw_text` = body); no field names are invented. Add typed models after real fixtures are captured.

## Next steps
1. Fetch the real Swagger from an IS 11.1 and diff against `OPERATIONS`.
2. Read each `pub.assets` page (Built-In Services Reference, 11.1) for inputs/outputs; mark VERIFIED with URL.
3. Record the ACL/permissions observed with a least-privilege user in PERMISSIONS.md.

## Observed on a real Integration Server 11.1 (reported by the user)
- `GET /admin/asset?package=<name>` -> **HTTP 500**, body
  `{"className":"com.softwareag.is.admin.AdminAPIException","message":"Category or Type must be provided to list Assets.", ...}`.
  So `GET /admin/asset` requires a **category or type** filter (exact parameter names still to be confirmed from the
  server's Swagger document / the diagnostics probes `assets_by_type`, `assets_by_category`,
  `assets_by_type_and_package`).
- `GET /admin/package` (names only) works; package names were returned.
- Connector change: only 429/502/503/504 are retried; other 5xx carry deterministic server messages and fail fast.
- `POST /admin/package/{p}/asset` is now a registered read-only operation ("Retrieves all the assets in a package",
  IBM docs); body/response unverified. The diagnostics send an empty `{}` body once to learn what it requires.

## VERIFIED on a live Integration Server 11.1 (diagnostics export + the server's own Swagger, 2026-12-17)
| Call | Result |
|---|---|
| `GET /admin/package` | 200 `{"packages":[{"name","url"}]}` - 536 packages on the test server, ~125 ms, 41 KB |
| `GET /admin/package?expand=true` | **timed out at 30 s** on that server -> never used by default |
| `GET /admin/package/{p}` | 200 `{packageName, enabled:"true" (string), loadok, loaderr, version, description, listACL, ...}` |
| `GET /admin/assettype` | 200 `{"assetTypes":[38 strings]}` e.g. "Flow Service", "Java Service", "Adapter Service", "Document Type", "NON_PUBLISHABLE_DOCUMENT_TYPE_ASSET", "SCHEMA", "JMS_TRIGGER", "JDBC_ADAPTER_CONNECTION" |
| `POST /admin/package/{p}/asset` body `{}` | **201** `{"assets":[{name (fully qualified), type, displayName, category (SERVICE/DOCTYPE/OTHER), visible ("private"), favorite, deprecated, since, tag:[]}]}` |
| same, with `{"includeDependency": true}` (Swagger `PackageAssetsIn`; also `assetType` array filter) | adds `references[]`, `dependents[]`, `referencesError`, `dependentsError` per asset (Swagger `AssetInfoOut`) |
| `GET /admin/asset?package=X` | 500 "Category or Type must be provided to list Assets" |
| `GET /admin/asset?type=Adapter Service` | 404 "There is no registered processor for type ..." (listed types are not all supported here) -> **not used** |
| `GET /admin/asset?category=...` | 500 "There are no registered processors for category ..." -> not used |
| `GET /admin/swagger/integrationServer` | 200, ~845 KB, ~1.9 s; OpenAPI 3 (`components.schemas`) |
The scanner now uses `GET /admin/package` + `POST /admin/package/{p}/asset {"includeDependency": true}`.
Observed key is `tag` (Swagger says `tags`); `visible` is a string ("private"), Swagger says boolean: the parser accepts both.
Still unverified: paging (none documented; asset lists were small), `pub.assets` invokes (disabled), adapter (`pub.art`) listings.

### Large packages (scan_config keys)
`includeDependency=true` makes the server compute dependencies, which can be slow for a big package. The asset call therefore has its own timeout and no retries (a retry of a slow call just repeats the wait):
- `asset_timeout_s` (default 60) - timeout of one package-asset request.
- `chunk_dependencies`: `auto` (default) = one request, and if it times out / fails, list the package without dependencies and then fetch dependencies one **asset type** at a time (`{"assetType":[T],"includeDependency":true}`); `always` = skip the first attempt; `never` = fail the package instead.
A type chunk that still fails leaves exactly its assets with `referencesError`/`dependentsError` set (never an empty "no dependencies").

### Load on the server (politeness)
Every request of a scan goes through one limiter in the connector (retries and chunk fallbacks included):
- one request in flight (`max_concurrent_requests`, default 1, max 8) and package concurrency 1 (`concurrency`, default 1; was 4);
- at least `request_interval_s` (default 0.5 s) between the start of two requests;
- after a timeout: `timeout_cooldown_s` (default 30 s) of silence, because the server keeps working on an abandoned request;
- 3 consecutive timeouts / 5xx / connection errors trip a breaker: 90 s of silence before the next request.
Rough cost of a full scan of 500 packages: >= 500 x (0.5 s + call time). Use `packages_exclude` (e.g. `Wm*`) to cut it.
