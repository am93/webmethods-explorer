# Integration Server API verification (IBM webMethods IS 11.1)

Scope: every IS call the app makes (`backend/app/scanner/is_connector.py` OPERATIONS, `is_source.py`,
`is_parsing.py`, `services/connection_tester.py`) checked against official documentation.
Date of check: 2026-12-17. No code was changed.

## Reachability honesty statement

* `docs.webmethods.io` (the host that holds the 11.1 `webhelp/pie-webhelp/to-admin_api_*.html` pages):
  **DNS fails (`getaddrinfo ENOTFOUND`)** from this environment on every attempt
  (`.../to-admin_api_18.html`, `.../to-admin_api_9.html`, `.../readme/service-changes_2.html`,
  `.../to-server_log_facilities_3.html`). Only search-result snippets of those pages were seen.
* `documentation.softwareag.com` pages (10.5/10.7/10.15 `to-admin_api_*`, `admin-api-changes_5`): **HTTP 404**.
* `www.ibm.com/docs/en/webmethods-integration/wm-integration-server/11.1.0?topic=...` **is reachable** and is the
  primary evidence below. Pages actually read in full or via targeted extraction:
  * REST URL Structure: https://www.ibm.com/docs/en/webmethods-integration/wm-integration-server/11.1.0?topic=api-rest-url-structure
  * Integration Server Administrator API Operations (table of ~400 ops): https://www.ibm.com/docs/en/webmethods-integration/wm-integration-server/11.1.0?topic=api-integration-server-administrator-operations
  * Expanding Responses: https://www.ibm.com/docs/en/webmethods-integration/wm-integration-server/11.1.0?topic=api-expanding-responses
  * Read-Only Administrator Access Changes (10.15): https://www.ibm.com/docs/en/webmethods-integration/wm-integration-server/11.1.0?topic=caaa-read-only-administrator-access-changes-in-integration-server-version-1015
  * Integration Server Messages (ISS.0030.*): https://www.ibm.com/docs/en/webmethods-integration/wm-integration-server/11.1.0?topic=reference-integration-server-messages
  * URL Client Uses to Invoke Services: https://www.ibm.com/docs/en/webmethods-integration/wm-integration-server/11.1.0?topic=client-url-uses-invoke-services
* Search-snippet only (not independently read): 11.1 release notes listing new `pub.assets` services
  (https://docs.webmethods.io/on-premises/webmethods-integration-server/en/11.1.0/readme/readme/service-changes_2.html),
  10.15 release notes PDF (anonymous swagger), IBM 11.1 known-issues page (getAssetInfo output typing).
* Not found anywhere: the Built-In Services Reference pages for `pub.assets:*` (inputs/outputs), any paging parameter
  for the Administrator API, any documented request body for `POST /admin/package/{packageName}/asset`,
  and the "Authentication and Authorization" / "Controlling Access" admin API pages (IBM returned
  "page cannot be displayed" for `topic=api-controlling-access-administrator`).

Status legend: VERIFIED = doc text seen; CONTRADICTED = docs say otherwise; UNVERIFIED = no primary source obtained;
SNIPPET = only a search-result excerpt of the page.

## 1. Calls

| # | Call in code | Status | Evidence / finding |
|---|---|---|---|
| 1 | `GET /admin/swagger/integrationServer` (`swagger`, also used as the "connect" step) | VERIFIED (path) | Operations page: "GET /admin/swagger ... Retrieves the Swagger documents for all administrative APIs in Integration Server"; text says it matches `GET /admin/swagger/integrationServer`. **Caveat (SNIPPET, 10.15 release notes):** "Integration Server allows all users to access the OpenAPI for a product using the GET /admin/swagger/productName operation without having to provide authentication credentials." A 200 here does NOT prove the credentials are valid. |
| 2 | `GET /admin/package` (`list_packages`) | VERIFIED | Operations page: "GET /admin/package - Retrieves all packages." REST URL page example: "HTTPS GET http://localhost:port/admin/package: retrieves all packages." |
| 3 | `GET /admin/package?expand=true` | VERIFIED | Expanding Responses page: include "the query parameter `expand=true`" to get full resources instead of links; example `GET /admin/package?expand=true` (version, publisher, load status). The default (no expand) returns an array of **links**, not names (SNIPPET of 10.7 page). So `parse_packages` on a non-expanded response sees links/URIs, not package names. Note: "GET /admin/port: This operation does not support the expand parameter." (per-operation exceptions exist). |
| 4 | `GET /admin/package/{packageName}` (`get_package`) | VERIFIED | Operations page: "Gets package information for a particular package."; REST URL page example `GET /admin/package/WmPublic`. Response fields not documented in what was read. |
| 5 | `GET /admin/assettype` (`list_asset_types`) | VERIFIED (path) | Operations page: "GET /admin/assettype - Retrieves a list of asset types." Response shape unknown. |
| 6 | `GET /admin/asset?package=<p>` (`list_assets`, current fallback in `is_source.list_package_assets`) | PARTLY CONTRADICTED | Path exists: "GET /admin/asset - Retrieve a list of assets that meet the filtering criteria." But **no parameters are documented on the page**, so `package=` is an unverified guess; the real server answers HTTP 500 (observed by the project). The documented package-scoped listing is call 7. |
| 7 | `POST /admin/package/{packageName}/asset` (NOT registered in code) | VERIFIED (exists), body UNVERIFIED | Operations page: "POST /admin/package/{packageName}/asset - Retrieves all the assets in a package." Described as a retrieval; no request body, params, paging or response shape on the page. See section 3 for permission impact. |
| 8 | `GET /admin/node` (`list_nodes`) | VERIFIED with different parameters | Operations page lists "GET /admin/node?package=<name>&since=<since>": "Retrieves all of the namespace nodes (assets) in a package that are compatible with a specific package version." Only documented query params: `package`, `since`. Also `GET /admin/node/{interface}` and `GET /admin/node/{interface}/{name}`. Code passes caller-supplied params only; never used by the scanner. |
| 9 | `GET /admin/package/{packageName}/dependent/asset` | VERIFIED | Operations page: "Retrieves assets in the specified package and in any dependent packages." Not used by the scanner. Response shape unknown. |
| 10 | `POST /invoke/pub.assets/getPackageAssetsWithFilter` | Service: SNIPPET; path form: partly VERIFIED; inputs UNVERIFIED | 11.1 release notes snippet: new service "Retrieves a list of assets in a package, optionally limiting results to a type of asset". Invoke URL page documents `/invoke/<folder.subfolder>/<service>` with a slash (example `/invoke/sample.webPageDemo/getProductCost`), POST and GET both allowed. Colon form `/invoke/is.assets:getChecksums` appears in an IBM Docker page (10.15) - note folder spelled `is.assets` there. JSON body/`Content-Type: application/json` handling on `/invoke` is not covered by the pages read. `packageName` input name UNVERIFIED. |
| 11 | `POST /invoke/pub.assets/getAssetInfo` | Service: SNIPPET; inputs UNVERIFIED | 11.1 release notes snippet ("retrieves information for a specific asset in a package"). Known-issues snippet: output `asset` typed Document List though single asset; `category` output shows interface info. |
| 12 | `POST /invoke/pub.assets/getAssetsFromDependentPackages` | Service: SNIPPET; inputs UNVERIFIED | Listed in the same 11.1 release notes. |
| 13 | `POST /invoke/pub.assets/getChecksums` | Service: SNIPPET; inputs UNVERIFIED | Software AG compendium (via search snippet): compare tooling requires `pub.assets:getChecksums` in WmPublic. IBM community post calls it "a grey area ... proprietary stuff" used by Designer compare. Not a documented public integration point. |
| 14 | `POST /invoke/pub.assets/getHostedAPIs` | UNVERIFIED | Only seen as a name in secondary listings. |
| 15 | `pub.assets:getPackageAssets`, `getGlobalVariableWithDependents` | UNVERIFIED (not registered) | Not found. Related documented admin op: "GET /admin/globalvariable/scan/{packageName} - Retrieves the global variables used in the package along with a list of assets that depend on (use) the global variable." |
| 16 | `pub.art.*` listing services | UNVERIFIED (not registered) | Nothing found. |
| 17 | Basic auth header | UNVERIFIED for the Admin API specifically | The page that states supported authentication methods could not be read. Messages page: "ISS.0030.0030E You must provide credentials to access the Administrator API" with the fix "Supply credentials or a session cookie". Invoke services support Basic generally (Digest page exists in 11.1 docs). No CSRF token requirement was found in anything read (absence of evidence only). |
| 18 | Write methods in OPERATIONS | n/a | The connector only issues GET/POST. Documented non-read operations exist on the same resources (`POST /admin/package/{packageName}` = enable/disable/reload/activate/archive/recover; `PATCH`/`DELETE` package). The allow-list regex on exact paths prevents these. |

## 2. Assumed parameters and response fields

| Assumption (file) | Status | Finding |
|---|---|---|
| `expand=true` on package list (`is_connector.list_packages`) | VERIFIED | See call 3. |
| `package` query param on `GET /admin/asset` (`is_source`) | UNVERIFIED / failing in practice | Not documented; server returns 500. |
| `packageName` service input (`is_source`, getPackageAssetsWithFilter and getChecksums) | UNVERIFIED | No Built-In Services Reference page reachable. |
| Swagger `info.version` equals IS version (`test_connection`) | UNVERIFIED | Nothing in docs links them. Docs say swagger is per product; value may be the API doc version. |
| Package list container keys `packages/package/items/result/data` (`is_parsing.PACKAGE_LIST_KEYS`) | UNVERIFIED | Docs only say "array of links" by default and full resources with expand. Real key names not documented in pages read. |
| Package fields `name/packageName`, `version`, `enabled`, `description` | UNVERIFIED | Expand page only mentions "version, publisher, and load status". |
| Asset keys `qualifiedName/fullName/assetName/name/id/nsName`, `assetType/type/nodeType`, `subtype`, `displayName`, `visibility`, `deprecated`, `checksum`, `references`, `dependents` | UNVERIFIED | No page read documents an asset response. |
| `referencesError` / `dependentsError` | UNVERIFIED | Not seen in any doc read; stays a brief-supplied name. |
| Asset type list keys | UNVERIFIED | |
| Checksum response (name,type,checksum) | UNVERIFIED | |
| HTTP 401 = bad credentials, 403 = permission | VERIFIED (semantics) | Messages ISS.0030.0030E (credentials required), ISS.0030.0018E (POST/PUT/PATCH/DELETE need administrators), ISS.0030.0019E (GET needs administrators or read-only administrators). Which HTTP status each maps to was not documented in pages read. |

## 3. Permissions (primary evidence)

* ISS.0030.0019E: "Only administrators and read-only administrators may issue GET requests to the Administrator API."
* ISS.0030.0018E: "Only administrators may issue POST, PUT, PATCH or DELETE requests to the Administrator API."
* 10.15+ page: "All members of the ReadOnlyAdministrators group have read-only access to the Administrator API." and "Groups that are allowed access to the ReadOnlyAdministrators ACL have read-only access to the Administrator API." (Before 10.15 the group came from `watt.adminapi.group.readOnly`; message ISS.0030.0014W refers to that setting.)
* **Consequence:** a read-only account (ReadOnlyAdministrators) is accepted for GET only. `POST /admin/package/{p}/asset` is a POST, so by these messages it needs the full Administrators group, even though it is a retrieval. A least-privilege read-only user probably cannot use call 7 (inference from the messages; confirm live). `POST /invoke/...` is governed by the service's own ACL, not these admin messages (ACL of `pub.assets` services unknown).
* The Swagger doc is anonymous (SNIPPET, 10.15 notes), so it says nothing about credentials/ACLs.

## 4. Corrections the code needs

1. **Asset listing:** replace `GET /admin/asset?package=X` by `POST /admin/package/{packageName}/asset` (documented as "Retrieves all the assets in a package"). Register it in `OPERATIONS` as an explicit read-only POST operation (note: the existing comment that this POST "looks like a create" is contradicted by the doc description) with an empty/`{}` JSON body first. Exact body fields (filters, type list, include references/dependents) and the response are NOT documented in readable pages: read them from the live `GET /admin/swagger/integrationServer` (the app's `diagnose()` already extracts the asset/package paths' parameters and `requestBody`).
2. **Fallback via `GET /admin/node?package=<name>`** is documented (params `package`, `since`) and returns "namespace nodes (assets) in a package"; consider as an alternative/secondary listing. It does not obviously include references/dependents.
3. **Permissions:** because the asset POST needs Administrators per ISS.0030.0018E, document that least-privilege (ReadOnlyAdministrators) works for GET operations only and update `docs/PERMISSIONS.md`; surface a clear 403 message ("Only administrators may issue POST...").
4. **Package listing without `expand`:** the default response is an array of links, so names must be derived from the link/URI (or call with `expand=true`, which is documented). `is_parsing.parse_packages` should be fixed against a captured real payload; `ISInventorySource(expand_packages=False)` default may therefore yield link objects without names.
5. **Connection test:** the "connect" step uses the anonymous Swagger endpoint and cannot validate credentials; the credential check is only the `list_packages` step. Do not treat Swagger 200 as "authenticated".
6. **`getChecksums` / `pub.assets:*` invokes:** keep disabled by default; service existence is only snippet-level, inputs are undocumented, and the community calls getChecksums "proprietary". Use `/invoke/<folder>/<service>` (slash form documented) with `Content-Type: application/json` only after confirming on the live server; the Docker doc uses the colon form and the folder `is.assets`, so check the actual folder name on the 11.1 server.
7. **`GET /admin/node`** is documented only with `package` and `since`; do not rely on other params.
8. **Retry policy:** `_send` retries HTTP 500 (and 429). A deterministic 500 from a wrong request (as with `/admin/asset?package=`) is retried 3 times needlessly; consider not retrying 500 for GET /admin/asset-style probes (code change out of scope here).

## 5. Paging guidance

* No paging/pagination parameter (`pageSize`, `startIndex`, `limit`, `offset`) is documented for any package or asset operation in the pages read (the six asset-related rows list none). The pagination/filtering pages of the guide (to-admin_api_1..30 on docs.webmethods.io) were unreachable, so this is "not found", not "does not exist".
* Practical guidance for 100+ packages: do not call `GET /admin/package?expand=true` as one huge response by default (the code already defaults to names-only). Fetch the link list once, then `GET /admin/package/{name}` per package with bounded concurrency, or use `expand=true` only after measuring response size on the live server. Use a generous read timeout and stream/size-cap the body. For assets, call the package asset operation once per package (already package-scoped, so no global paging needed).

## 6. Still unknown - needs the live server Swagger

* Request body schema (filters, asset types, flags for references/dependents) of `POST /admin/package/{packageName}/asset`.
* Response structure of that call: container key, per-asset keys (name, type, checksum), `references`/`dependents` structure, and whether `referencesError`/`dependentsError` exist.
* What `GET /admin/asset` really requires (its query parameters) and why `?package=` gives 500.
* Response shapes of `GET /admin/package` (links form and expanded form), `GET /admin/package/{p}`, `GET /admin/assettype`, `GET /admin/node`, `.../dependent/asset`.
* Any paging parameters.
* Exact Admin API authentication methods (Basic vs session cookie) and any CSRF/session handling; HTTP status codes used for ISS.0030.* errors.
* Whether ReadOnlyAdministrators can call the POST asset operation (docs messages suggest not).
* Input/output signatures and ACLs of `pub.assets:getPackageAssetsWithFilter`, `getAssetInfo`, `getAssetsFromDependentPackages`, `getChecksums`, `getHostedAPIs`; JSON body support on `/invoke`; slash vs colon path form and folder name (`pub.assets` vs `is.assets`).
* Whether Swagger `info.version` reflects the product version.
* WmART `pub.art.*` listing services.
