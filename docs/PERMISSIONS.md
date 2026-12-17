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

## Update: findings from docs/IS_API_VERIFICATION.md (not yet confirmed on a live server)
- Integration Server messages ISS.0030.0018E / ISS.0030.0019E suggest the read-only administrators group can
  issue **GET only**, while **POST needs the full Administrators group**. The asset retrieval call
  `POST /admin/package/{packageName}/asset` is a POST that only reads, so a least-privilege read-only account
  will probably get **403** on it. This is an inference; confirm on a real server.
- `GET /admin/swagger/integrationServer` is probably reachable without credentials (snippet-level evidence),
  so the "connect" test step cannot prove credentials work; only `list_packages` does.
