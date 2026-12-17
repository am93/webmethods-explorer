# Permissions and read-only guarantee

## Account
Use a dedicated Integration Server user, never Administrator. Required group/ACL
membership is **not yet verified**; determine it empirically against a real IS 11.1 in
Phase 2 (start with a user in a group allowed on the `/admin` REST API and ACLs of the
services listed below, then record the minimum set here).

## What the connector can call
Defined in `backend/app/scanner/is_connector.py` `OPERATIONS`; enforced by an allow-list
(method + exact path regex, path parameters restricted to `[A-Za-z0-9_.-]`) checked before
every request. Anything else raises `ISNotAllowedError` without network I/O.

| Call | Method | Read-only? |
|---|---|---|
| `/admin/swagger/integrationServer` | GET | Yes (GET, documentation retrieval) |
| `/admin/package`, `/admin/package/{p}`, `/admin/assettype`, `/admin/asset`, `/admin/node`, `/admin/package/{p}/dependent/asset` | GET | Presumed (GET), endpoints UNVERIFIED |
| `/invoke/pub.assets/{getAssetInfo,getAssetsFromDependentPackages,getPackageAssetsWithFilter,getChecksums,getHostedAPIs}` | POST | Presumed from the "get*" names and descriptions ("retrieves ..."), NOT verified. **Disabled by default**; enable only after confirming against the 11.1 reference. |

Explicitly excluded: `POST /admin/package/{p}/asset` (possible mutation), any PUT/PATCH/DELETE,
any pub.art.* or other service not listed above.

## Secrets
The password is held as a pydantic `SecretStr`, sent only in the Basic Authorization
header, redacted from exception text, and never logged (logs contain method, path, status).
