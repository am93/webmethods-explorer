# Local-folder source (no REST, no server load)

Instance type **Local folder**: the app reads a *copy* of an Integration Server `Packages` folder from disk.
It never connects to a server and never writes to the folder. Chosen because scanning a production IS via REST
overloaded it (see `docs/IS_API_NOTES.md`, "Load on the server").

## What to point it at
The `Packages` folder (every sub-folder that contains a `manifest.v3` is a package), or a single package folder.
Example (Windows): `D:\Dev\00_integration_server_repo\Integration%20Server\SoftwareAG\assets\IS\Packages`.
Scan *only* / *Skip* package patterns (e.g. `Wm*`) work here too.

## File formats read (seen in real IS 11.1 files; see `backend/app/scanner/folder_source.py`)
| File | Meaning | Used for |
|---|---|---|
| `<pkg>/manifest.v3` | XML `<Values>` | package version, enabled (yes/no) |
| `<pkg>/ns/a/b/name/node.ndf` | one dir per **asset** | type (`svc_type` e.g. `flow`, else `node_type` e.g. `record`), subtype, `is_public` |
| `<dir>/node.idf` | **folder** node (`node_type=interface`) | ignored (folders come from the names) |
| `<asset dir>/flow.xml` | flow service body | `INVOKE`/`MAPINVOKE` `SERVICE="ns:name"` -> **invokes** |
| `<value name="rec_ref">ns:doc</value>` in `node.ndf` (every `recref` field of `sig_in`/`sig_out`) | document-type reference (**verified** on a real file) | **uses_document** |
| `rec_ref` in `flow.xml` pipeline maps; `serviceToInvoke` of `circuitbreakersettings` | same / fallback service (formats unverified) | uses_document / invokes |
| `*.bak`, other files | | ignored |
Qualified name: `ns/acm/api/pub/apiTemplate` -> `acm.api.pub:apiTemplate`.

## Honest limits
* Dependencies are **static** (read from files, confidence `static`), not server-reported. References to assets that are
  not in the folder (e.g. `pub.*` built-ins from WmPublic) are shown as **unresolved**, not dropped.
* Calls made from inside **Java/C/adapter code** cannot be seen; such assets carry a `references_error`
  ("calls ... not analysed") so an empty list is never read as "no dependencies".
* Dependents (who uses X) are derived from the other assets' references.
* Use *Edit instance -> Save diagnostics*: for a folder it returns a structure-only survey (counts of file kinds,
  `svc_type`/`node_type` values, flow element + attribute names, number of `rec_ref` values; no names/contents), so
  the parser can be checked and corrected on the whole folder without sharing any asset names.
* Triggers, adapter connections/services, REST resources etc. are listed as assets with their raw `node_type`;
  their internal references (e.g. a trigger's subscribed documents and services) are not extracted yet.
* `.xml` with DOCTYPE/ENTITY declarations is refused; files over 50 MB are skipped (reported as extraction errors).
