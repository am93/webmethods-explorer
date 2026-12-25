# wm-depends review (main @ edd47a2, read-only)

**Summary:** The code is in good shape and security is solid for its stated threat model. The most serious problem is that the Release check can show green "No relation to the release pool" when a relation exists. I reproduced three separate causes (findings 1, 2 and 4) with synthetic folders.

"Reproduced" means I ran it. "Read" means I traced the code only. Backend paths are under `backend/app/`, frontend paths under `frontend/src/`.

## High

**1. One unreadable `node.ndf` makes a full scan mark the real asset as removed.** (Reproduced)
- **Where:** `scanner/folder_source.py:435-438`, `services/scan_service.py:299-330` and `625-664`
- **Cause:** on a read or parse error the asset has no type, so it is stored as a new `unknown` asset. The real `flow` row is not in `seen`, and the scan still ends `succeeded, complete`. The "keep previously extracted metadata" branch is never reached for an already known asset.
- **Scenario:** a file is half-copied or locked during a scan. The asset's tickets no longer count and its outgoing edges are deleted. When the broken asset was a pool entity that used the new ticket's entity, the release check went from 1 finding to 0 findings with no warnings. The UI shows that as green.
- **Fix:** when the type is unknown because of an error, reuse the existing live row(s) with the same package and qualified name, and add their real keys to `seen`.

**2. Moving an entity to another package, or renaming a package, leaves references to it unresolved after a "successful" full scan.** (Reproduced)
- **Where:** `services/scan_service.py:1083-1100` (resolve) runs before `1138-1144` (remove)
- **Cause:** the old and new copies are both alive while references are resolved, so the target is ambiguous.
- **Scenario:** I moved the new ticket's entity from package A to D. The release check then gave 0 findings and 0 warnings, and an incremental scan with no other changes did not repair it. A second full scan did.
- **Fix:** run `_reresolve_unresolved` after `_mark_removed`, ideally in the same transaction. Also have the release check count unresolved or ambiguous references that point *at* the new ticket's entities.

## Medium

**3. Release-check results and the dependency graph stay stale after a rescan.** (Read)
- **Where:** `hooks/useScans.ts:42-46`, `hooks/useGraph.ts:54-70`
- **Scenario:** finishing a scan invalidates `inv`, `scans` and `git`, but not `release`. The graph does not use react-query, so it is not refreshed either. An old green result stays on screen without the "stale" dimming.
- **Fix:** also invalidate `["release"]`, and refetch the graph when a scan finishes.

**4. The release check does not warn when an entity's calls are unknown.** (Reproduced)
- **Where:** `services/release_check.py:153-215`
- **Scenario:** a ticket carried only by an unanalysed Java service returns 0 findings and no warnings, so the UI shows green. `RELEASE_CHECK.md` lists unseen Java calls as a limit, but also says anything that limited the comparison turns the line amber.
- **Fix:** warn with the number of new-ticket and pool entities that have `references_error` or a non-`ok` extraction status.

**5. The main dependency graph can freeze the browser tab.** (Layout timed in Node, not in a browser)
- **Where:** `components/DependencyGraph/layout.ts:16`, `stores/graphStore.ts:5` (300-node limit)
- **Cause:** ELK runs on the main thread, although `ARCHITECTURE.md` says it uses a worker.
- **Measured on synthetic graphs:**

| Graph shape | Nodes / edges | Main thread blocked |
|---|---|---|
| Acyclic, hub-like | 150 / 300 | about 0.9 s |
| Acyclic, hub-like | 300 / 600 | 3.8 s |
| Uniform random (harsher) | 300 / 600 | 23 s |
| Uniform random (harsher) | 300 / 1200 | stack overflow |

- The Changes view already guards against this at 150 nodes/edges and falls back to a grid. The main graph has neither, so after a failed layout new nodes sit at (0,0).
- **Fix:** reuse that guard and grid fallback, or move ELK to a real worker (the CSP already allows `worker-src 'self' blob:`).

**6. Edge counts double at depth 2 or more with direction "both".** (Reproduced)
- **Where:** `dependencies/graph_builder.py:215-249` (entity) and `406-456` (package)
- **Scenario:** A→B shows 1 at depth 1 and 2 at depth 2, because the next level fetches the same rows again.
- **Fix:** skip dependency ids or aggregate rows that were already processed.

**7. Upgrades are not crash-safe, and no backup is taken first.** (Reproduced)
- **Where:** `database/database.py:37-42`, migrations `0005` and `0007`
- **Cause:** schema changes persist even when the migration fails and rolls back.
- **Scenario:** I killed the process during 0007. The next start reported success, but the search index's update triggers were gone for good, so search silently goes stale for changed assets.
- **Fix:** copy the database automatically before a pending migration (`_sqlite_copy` exists). Make migrations truly transactional, or recreate the triggers from fixed SQL.

**8. A restore can leave the app unable to start, and a staged restore cannot be cancelled.**
- **Where:** `services/backup_service.py:92-165`
- **Newer schema (reproduced):** a backup from a newer app version passes validation and replaces the live database. Startup then fails with "Can't locate revision". Fix: reject unknown schema revisions when staging.
- **No cancel (read):** neither the API nor the UI shows or cancels a staged restore. One staged and forgotten replaces newer data at the next restart, although a `pre-restore` copy is kept. `pending_restore_exists` is there but unused.
- **Damaged live database (reproduced with a fully overwritten file):** the staged restore is refused because the safety copy fails first. Page-level damage may behave differently. Fix: if the copy fails, move the damaged file aside and continue.

**9. The database grows without limit.** (Reproduced)
- **Where:** `services/scan_service.py:259-268`, `352`
- **Scenario:** each scan adds a `scan_error` row for every degraded asset, for example every unanalysed Java or adapter service. An interrupted scan clears all checksums, so the next one snapshots every asset again. `asset_snapshot` is written but never read. Scheduled scans make this worse, and backups grow with it.
- **Fix:** stop writing snapshots, and keep details for only the last N scans per instance.

**10. Scanning one package hides the "scan may be stale" warning in Changes.** (Read)
- **Where:** `services/git_changes.py:57-81`
- **Scenario:** `last_scan` accepts any kind of scan, including single-package and code-only ones. After such a scan the warning disappears while other packages are still out of date.
- **Fix:** base the check on the last full or incremental scan.

## Low

- **11. Deleting an instance** (`api/instances.py:95`, `components/Instances/InstancesDialog.tsx:55`; read): the confirmation does not say the release ticket pool is deleted too, and that is user-entered data a rescan cannot rebuild. Deletion is also allowed during a scan. Mention the pool, and return 409 while a scan is active.
- **12. `~` paths** (`api/instances.py:52`, `services/scan_service.py:117`; reproduced): `~/Packages` is accepted on save, then every scan fails with "folder does not exist". Store the expanded path.
- **13. Late graph responses** (`hooks/useGraph.ts:107-143`; read): "Expand" requests have no abort or instance check, so a late response can merge into another instance's graph. Merges can also exceed 300 nodes.
- **14. Accessibility** (`components/DependencyGraph/index.tsx:188, 219`; read): the node menu opens only by mouse, does not close on Escape and does not move focus. The package tree already handles the keyboard menu key.
- **15. No React error boundary** (`main.tsx`; confirmed by search): one render error blanks the whole app.
- **16. Dependency refresh** (`services/scan_service.py:381-391`; timed): the delete step grows faster than linearly, at 0.2, 1.0 and 3.4 s for 5k, 10k and 20k assets. The whole refresh took 11 s at 20k. The JSON `reported_by` condition is the likely cause. Folder scans never report dependents, so it could be skipped for them.
- **17. Build and docs:**
  - Windows is the only shipped platform, but push/PR CI runs only on Linux, so Windows breakage first shows at release time. Add a Windows backend test job.
  - `PACKAGING.md` still describes a Linux release build that `release.yml` no longer has.
  - `frontend/tsconfig.tsbuildinfo` is a build output committed to git.

## Test gaps

The suites pass but do not cover:
- a known asset becoming unreadable
- an entity moving between packages
- edge counts at depth 2 or more
- a migration being killed midway
- restoring a newer-schema or damaged database
- the release check refreshing after a scan
- a large main dependency graph

## Product improvements (not defects)

1. Show how complete the release check is, e.g. "12 of 14 entities fully analysed".
2. Export release-check results to CSV or Markdown for release notes.
3. Optionally follow dependencies through intermediate entities in the release check. One hop is documented behaviour today.
4. Extract trigger subscriptions and adapter references, already listed as missing in `LOCAL_FOLDER.md`.
5. Offer scheduled backups with a retention limit.
6. Add a Python lockfile for reproducible release builds. Unpinned dependencies are a documented choice.

## Security

I found no exploitable issue by reading:
- The Host, Origin and CSRF-header checks are sound.
- Static files and backup names are protected against path traversal.
- Search input is quoted or bound.
- CSV cells are protected against formula injection.
- XML with DOCTYPE/ENTITY is refused.
- Git is read through dulwich with no subprocess.
- Shutdown accepts only loopback clients and ignores proxy headers.

I did not report the documented choices: no login, unsigned exe, placeholder licence.

## Checks run

- **Backend:** 572 passed, 1 skipped; ruff clean. Local Python is 3.15, CI uses 3.12.
- **Frontend:** 339 passed; eslint and tsc clean.
- **Working tree:** clean afterwards. My scripts were kept in a session scratch folder.

## Not examined

- `gitview/mapping.py`, `scanner/code_analysis.py`, and migrations 0001–0003
- most of the package tree, entity details, commit tree and scans panel
- packaging scripts, Windows behaviour, and the app running in a browser
- dependency vulnerability audits, since they send the package list to an outside service
- real Integration Server data; all reproductions used small synthetic folders

**Suggested order:** 1 and 2 first, then 3 and 4, since together they decide whether a green release check can be trusted. Then 7 and 8 before the next release that includes a migration.