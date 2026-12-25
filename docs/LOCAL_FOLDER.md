# Local-folder source (the only source)

Instance type **Local folder**: the app reads a *copy* of an Integration Server `Packages` folder from disk.
It never connects to a server and never writes to the folder. The earlier REST access to the server was removed because scanning a production IS that way overloaded it.

## What to point it at
The `Packages` folder (every sub-folder that contains a `manifest.v3` is a package), or a single package folder.
Example (Windows): `D:\Dev\00_integration_server_repo\Integration%20Server\SoftwareAG\assets\IS\Packages`.
Scan *only* / *Skip* package patterns (e.g. `Wm*`) work here too.

## Parallel packages (`scan_config.concurrency`, 1-16, default 4)
The instance form has a numeric field **Parallel packages**. Several packages are read and parsed at the same time;
more is faster on SSDs and network drives with many small files, but uses more disk and CPU. Use **1** if the disk is
slow or antivirus makes scanning unstable. A missing or invalid stored value means 4 (existing instances therefore
scan with 4 after an upgrade); the API answers 422 for a new value that is not a whole number from 1 to 16.
The result of a scan does not depend on the setting (same assets, dependencies, errors and counters; only the order
of insertion differs).

Safety rules: files are read and parsed with no database transaction open; the per-package writes of a scan go through
one lock (one writer at a time; the later stages - dependencies, code search, removal - run after all packages and
rely on SQLite `busy_timeout` 30 s as a second line of defence), per-package results are merged
in listing order after all packages finished, and dependency refresh, code search and removal marking run only after
the last package finished. When removal marking removes something, references are resolved again in the same
transaction, so references to a moved or renamed target resolve in that scan. **Cancel** stops all packages in flight after their current step; packages already saved
stay, nothing is marked removed.

## Reading files and timing
Every `node.ndf` / `flow.xml` is opened **once** per scan: the sha256 stored as checksum, the DOCTYPE/ENTITY check and the
XML parse all use the same bytes (digests are identical to the former two-read code, so existing databases do not see
every asset as changed). Symbolic links are still refused. The optional code search still reads Java sources and
`node.ndf` files separately (it is a different stage and is never given cached contents, to keep memory bounded).
Each scan records where its time went (`progress.timing` in the scan API; shown as "Timing: ..." in the Scans dialog and
logged at INFO in `logs/explorer.log` with counts only): listing, read+parse (sum over packages and elapsed time),
saving, dependency refresh, code search, removal marking, files opened and bytes read.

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

## Change tickets
Many teams note each change in the flow's comment (`node_comment` in `node.ndf`). The scanner reads **change lines** of the form

    2026-01-15: jdoe: XYZ-1234: SME - description

i.e. `date: user: TICKET: description`. This is **the team's own convention, not an Integration Server file format**:
the server does not produce or validate it, and lines that do not match are not change lines (the comment itself stays
untouched). Per asset the app stores the **latest date** found and **all ticket numbers** (upper-cased, so `xyz-1234`
and `XYZ-1234` are the same ticket).

**Fallback for free-form comments.** Not everybody follows the convention, so the whole comment is also searched for
free-form tickets:

* A free-form ticket is **exactly three upper-case ASCII letters, a dash and 1 to 6 digits** (`TSK-1234`), as a token
  of its own: not preceded by a letter, digit or underscore (`ABCTSK-12`, `xTSK-12` are not tickets) and not followed
  by a letter or digit (`TSK-1234567`, `TSK-12AB` are not). Punctuation and spaces around it are fine: `(TSK-1234)`,
  `[TSK-12]`, `TSK-1234:`, `TSK-1,TSK-2`, and a Jira link `https://.../browse/TSK-1234` counts too.
* **Lower case is not matched** (`tsk-1234`), and neither are other shapes (`AB-12`, `ABCD-12`, `TSK-`, `TSK- 12`).
  Those are only recognised on a well-formed change line, whose ticket may be any letters/digits prefix.
* Dashes pasted from Word or Jira (en/em dash, non-breaking hyphen, minus sign, figure dash) count as `-`;
  non-breaking spaces count as spaces; zero-width characters are ignored (`TSK-1<ZWSP>2` is `TSK-12`); decomposed
  accents are composed first, so an accented letter or a combining mark right before or after the token blocks it.
  Entities in `node.ndf` (`&#8211;`, CDATA) are decoded by the XML parser first.
* **Stop-list**: standards, encodings and technical terms that look like tickets are never free-form tickets. Their
  prefixes (case-exact): `UTF UCS ISO IEC DIN RFC CVE CWE SHA RSA AES TLS SSL JDK JRE JVM JSR JEP PEP EJB JMS ASN
  TCP UDP GMT UTC LPT DDR` (so `UTF-8`, `SHA-256`, `ISO-9001` are ignored, and their lines give no date). A team whose
  real prefix collides can still record it with a strict change line (`2026-01-15: jdoe: SHA-12: text`). Other
  ticket-shaped words (e.g. `API-2`, `XML-1`) are not listed and do count as tickets.
* Tickets of the change lines come first, then free-form ones not already listed, in order of appearance. At most
  **200** free-form tickets are kept per asset; change-line tickets do not count toward that and are never dropped.
* *Last change* comes from the change lines only. Only when an asset has no well-formed change line, it is the latest
  valid date (`YYYY-MM-DD`) written on a line that carries a free-form ticket (e.g. `2026-01-15 fixed TSK-1234`).

* **Details**: the asset detail panel shows *Last change* and the ticket chips (*Tickets* shows `-` when the asset has
  none). The package detail panel lists **Change tickets**: the distinct tickets of the package's (non-removed)
  entities, naturally sorted, each with the number of entities carrying it (`XYZ-1234 · 3`); the first 30 are shown
  with a *+N more* expander, and a package without any says so. It always lists all of the package's tickets, also
  while a Ticket filter is active. Clicking any ticket chip sets the Ticket filter; the package or asset stays selected.
* **Ticket filter** (left panel): type a whole ticket name (case-insensitive, no partial match, e.g. `XYZ-1234`). The
  package list then shows only packages that have at least one asset with that ticket, expanding a package shows only
  those assets (and the folders leading to them), and search results are restricted the same way. The API takes
  `?ticket=` on `packages`, `packages/{name}/tree`, `assets` and `search`.
* **Graph**: with a ticket filter set, *Add all packages with this ticket to graph* adds every such package as a
  package-level seed (`ticket:<T>`). Only the assets carrying that ticket count as references of those packages, so
  the graph shows how the change's entities depend on each other and on others, not the whole packages.
  *Add all entities with this ticket to graph* puts the entities themselves (up to 300) on the graph and switches
  it to the *By asset* view. There, like reference packages, the entities you added (by ticket or with *Add to
  graph*) get a thick accent border and a *ref* badge; the entities shown as their dependencies or dependents do not.
* **Existing data**: assets stored before this feature are filled by migration 0005 from the comment already stored as
  their description (`asset.description`), and the free-form tickets by migration 0007 (additive: it only adds missing
  tickets and fills an empty *Last change*), so no rescan is needed. A rescan replaces an asset's tickets and date with
  what its comment says now.
* **Known limits**: package coverage numbers stay package-wide.
* If you add an asset to the graph *before* adding its ticket, its package is already a plain seed and the ticket restriction does not apply to that package (a plain package seed wins). Add the ticket first, or clear the graph and start from the ticket.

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

## Optional code analysis (`analyze_code`)
Instance option "Also search Java sources and adapter/trigger files". After the normal scan, the app searches
`*.java` files (outside `ns/`) and the `node.ndf` of every non-flow, non-document asset for strings equal to the
name of an asset in the inventory (`ns.folder:service`, or `"ns.folder", "service"` as in `Service.doInvoke`).
Hits are stored as `inferred` dependencies (evidence: file and line). A Java file is attributed to the services in
the folder named like its path (`code/source/a/b/Util.java` -> `a.b.Util:*`); files that cannot be matched are
reported as warnings. UNVERIFIED against real packages; names built at runtime are not detectable.

### Adapter and connection settings (`IRTNODE_PROPERTY`)

With code analysis on, the `IRTNODE_PROPERTY` value in the `node.ndf` of adapter services, connections, adapter
notifications and similar nodes is base64-decoded (gzip/zlib and UTF-16 are handled if present). Every known asset
name found in the decoded settings becomes an *inferred* dependency; a name that follows `connectionName` is
recorded as `uses_connection`, other names as `references`. The evidence shows `via: IRTNODE_PROPERTY`.

**Unverified:** the real container format behind the base64 is not documented. The decoder takes the printable
text runs out of whatever the bytes are, so it works for plain text and for binary serialisations that store
strings as text, but names stored in another encoding are not found. Check a connection's dependencies after a
"Re-scan code only" and tell us if one is missing.

### Code-only scans: scope

"Re-scan code only" follows the scan type in the Scans dialog: **Full** searches every package, **Package** only the
chosen one (the package selected in the tree is preselected), **Incremental** only packages whose Java files or
searched `node.ndf` files (path, size, modification time) changed since their last code scan, or when the set of
known asset names changed (a new asset can be referenced by old code). The fingerprint is kept in the package row.

Assets the code search covered are no longer listed as problems: the note "calls made from inside its code are not
analysed" is removed from them by the code scan (and never added by a scan that has code analysis on). Without a
code search the note stays, because the gap is real.

### Java services

A Java service lives in a class named after its folder (`code/source/a/b/Util.java` for the folder `a.b.Util`),
and each service is a method of that class named like the service. The code search reads **only** the class files
that belong to a Java service folder of the package (other `.java` files are counted, never opened), tokenises
each file once (linear time; strings and comments are skipped, braces are counted) and attributes every known
asset name found inside a service's method to **that service only**. A name found outside the service methods
(a helper, a field) could belong to any service of the class and is attributed to all of them. Names built at
runtime are invisible. Several packages are searched in parallel (the instance's "Parallel packages" setting).

Problem list: a Java service whose class file was found and read loses the "not analysed" note, also after later
plain scans. A Java service **without** a readable source file gets the specific note "Java source file not
found ..." instead (so it is still listed), also after later plain scans, until a code scan finds the source.
The attribution to methods is a heuristic: unusual layouts (methods of nested classes, services whose method
name differs from the service name) fall back to the conservative "all services of the class".
