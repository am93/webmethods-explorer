# Integration Server 11.1 API notes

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
