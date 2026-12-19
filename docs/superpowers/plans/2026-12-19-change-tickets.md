# Change tickets from node comments - Implementation Plan

**Goal:** Read the change-log lines in a node's `node_comment`, store the latest change date and all ticket numbers per asset, let the user find packages/entities by ticket (whole name, e.g. `XYZ-1234`) and add all packages of a ticket to the graph, considering only that ticket's entities as references.

**Spec (from the user):** In `node.ndf` the `node_comment` value (multi-line text) may contain a history like

```
Documentation:
https://.../API_getAccountChannelsList

History:
2026-12-07: jdoe: XYZ-1234: Example change description
```

A change line = `date : username : ticket : description`. For each such line: remember the **latest date** found in the file and **all ticket numbers**. Then: (1) find packages and child entities by ticket number (whole name). In the side view only packages with that ticket appear; when expanded, only the entities with that ticket appear. (2) An option adds all packages that correspond to a ticket to the graph view (as reference); added this way only the entities with this ticket are considered as reference.

## Global Constraints

- The app is **read-only**: never modify the IS or the scanned folder. Never store, log or expose passwords (see `backend/app/security.py`, `docs/SECURITY.md`; keep every new endpoint behind the existing request guard, no new CORS).
- Work in `/Users/devuser/Dev/wm-depends` on the current branch `feature/change-tickets`; commit each task (message ends with the two trailer lines below). **Never push, never run the release workflow.** Never commit `frontend/tsconfig.tsbuildinfo`.
- Commit trailer lines (exact): `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_0188upJ64rB3SYTpwUSwcXkx`.
- Processes on ports 8000/8001 belong to someone else: do not touch them. If you start the app use another port (e.g. 8319) and a throwaway `WM_EXPLORER_HOME` under `/private/tmp/claude-501/s/322408197292/scratchpad/`; stop only what you started.
- Backend checks (run in `backend/`): `.venv/bin/ruff check .` (E501 limit 110) and `.venv/bin/pytest -q -p no:cacheprovider` (baseline: 202 passed, 1 skipped). Frontend checks (in `frontend/`): `npx tsc -b && npm run lint && npx vitest run && npm run build` (baseline 147 tests). Do not pass `--silent` to lint.
- Alembic head is `0004` (`backend/app/database/migrations/versions/`). SQLite + SQLAlchemy 2, pydantic v2, FastAPI. Frontend: React 19, strict TS, @tanstack/react-query, Tailwind v4, themes via tokens (no hard-coded colours).
- Never invent IS file formats: the change-line format above is the user's convention, not an IS format - say so in docs.
- No ReDoS: every regex must be linear on hostile input (bounded quantifiers); add a pathological-input test.
- Existing databases must work: assets stored before this feature get their tickets via migration backfill from `asset.description` (which holds the `node_comment`).

## Task 1: Parse and store change info (backend)

**Files:** new `backend/app/scanner/change_log.py`; model + migration `0005`; `backend/app/services/scan_service.py` (where `a.description` is set, ~line 239, new-asset path ~309); `backend/app/api/schemas.py` (`AssetOut`); tests `backend/tests/test_change_log.py`.

- `parse_change_log(text: str | None) -> ChangeInfo` with `ChangeInfo(last_date: date | None, tickets: list[str])`.
  - A change line matches `YYYY-MM-DD` `:` username `:` ticket `:` (then the description, which is not needed). Whitespace around the colons is optional. Username = 1-64 chars without `:` or newline, trimmed, non-empty. Ticket = `[A-Za-z][A-Za-z0-9]*-\d+`, **normalised to upper case**. The date must be a real calendar date (invalid dates: the line is ignored). The pattern may start anywhere on a line (not necessarily column 0) but the date must not be preceded by a digit.
  - `last_date` = the maximum date of all matching lines; `tickets` = unique tickets in order of first appearance. No match -> `ChangeInfo(None, [])`. `None`/empty text -> same.
  - Example: the line `2026-12-07: jdoe: XYZ-1234: Example change description` gives date 2026-12-07, ticket `XYZ-1234`. Two lines (2026-01-05 XYZ-1, 2026-03-01 XYZ-2) give 2026-03-01 and [XYZ-1, XYZ-2]. A URL such as `https://x/pages/24247566481/API_get:foo: bar` must NOT match.
- Storage: column `asset.last_change_date` (Date, nullable) and table `asset_ticket(asset_id FK -> asset.id ON DELETE CASCADE, instance_id, ticket, PRIMARY KEY (asset_id, ticket), index (instance_id, ticket))`. Model class `AssetTicket`. Migration `0005` creates both and **backfills** from `asset.description` for non-removed and removed assets, in keyset pages (the 0004 migration is the pattern), no whole-table load.
- Scan: when an asset is inserted or updated from a scan (`ra.description`), set `last_change_date` and replace its ticket rows. Unchanged assets are not touched. Soft-removed assets keep their rows (all reads filter `removed_at IS NULL`).
- API: `AssetOut` (and thus `AssetDetail`, search and list results) gets `last_change_date: date | None` and `tickets: list[str]` (sorted). No N+1 queries on list pages (batch-load tickets for the page).
- Tests: parser table (examples above, upper-casing, invalid date, URL, username with dots, tickets with digits in the project key like `AB2-7`, multiple lines, CRLF), pathological input (e.g. 1 MB of `2026-01-01:` repeated and of `a:` repeated finish in < 2 s), a scan of a synthetic folder with a flow `node.ndf` containing such a comment stores date + tickets and returns them from `GET /api/assets/{id}`, a rescan after the comment changes replaces them, migration backfill test (set alembic_version to 0004 with a stored description, upgrade, tickets present).
- Run all backend checks; commit.

## Task 2: Find by ticket (backend API)

**Files:** `backend/app/api/packages.py`, `search.py`, `assets.py`, `backend/app/database/repository.py`, `schemas.py`; tests `backend/tests/test_ticket_filter.py`.

- Query parameter `ticket` (max_length 64, matched **whole and case-insensitively**: `xyz-1234` finds `XYZ-1234`, never `XYZ-12340`) on:
  - `GET /api/instances/{iid}/packages`: only packages that have at least one non-removed asset with the ticket; `total` correct; sorted as before.
  - `GET /api/instances/{iid}/packages/{name}/tree`: only the nodes that lead to ticketed entities - at the root and in every folder, show only the folders that contain (at any depth) a ticketed entity and only the ticketed entities. Folder/entity counts shown in the nodes (if the tree reports counts) count only ticketed entities. Without `ticket` behaviour is unchanged.
  - `GET /api/search` and `GET /api/instances/{iid}/assets`: additionally restrict to assets with the ticket (combinable with the existing filters and text query).
- Packages list items may also carry nothing new; do not add package-level fields.
- Tests: whole-name matching, case-insensitivity, a package without the ticket is absent, tree shows only matching entities and only the folders on their path, combination with text query, removed assets ignored, unknown ticket -> empty page (not an error), SQL-injection-ish ticket text is just a non-match.
- Document the parameter in `docs/API_CONTRACT.md`. Run all backend checks; commit.

## Task 3: Graph by ticket (backend)

**Files:** `backend/app/dependencies/schemas.py`, `graph_builder.py`, `backend/app/api/dependencies.py` if needed; tests `backend/tests/test_graph_ticket.py`.

- In `GraphRequest.seeds` (package level) a new seed token `ticket:<TICKET>` means: all packages that have a non-removed asset with that ticket (whole name, case-insensitive), added as seed packages. Existing `pkg:<name>` seeds behave exactly as before.
- Restriction: for packages that were seeded **by a ticket**, only the entities with that ticket count as references: an aggregated package edge is included only when each of its endpoints that lies in such a ticket-seeded package is an entity with the ticket. (Edges between a ticket package and a neighbour package are computed from the ticketed entities of the ticket package; the neighbour side is unrestricted unless it is itself ticket-seeded.) When the same package is also seeded plainly (`pkg:X`), the plain seed wins for that package (no restriction).
- Expanding such a package to entity level (`expand_packages`) shows only its ticketed entities; related-reference expansion (`expand_related`) keeps working with the same restriction on the ticket package's side.
- Unknown ticket -> empty graph, not an error. `ticket:` token with garbage characters -> treated as a non-matching ticket (no 500).
- Tests with a small seeded DB (packages A, B, C; A has entities a1 (ticket T1), a2 (no ticket); a1 -> B, a2 -> C): graph for `ticket:T1` contains A and B but not C; with `pkg:A` it contains B and C; incoming direction works; edge counts only count ticketed entities; combined seeds; expanding A shows only a1.
- Update `docs/API_CONTRACT.md`. Run all backend checks; commit.

## Task 4: Frontend

**Files:** `frontend/src/api/*` (types: `last_change_date`, `tickets`; `ticket` params), the left panel (`components/PackageTree`, `components/Search`), `components/EntityDetails`, graph store (`stores/graphStore.ts`, `graphSeeds.ts`) + tests next to them.

- A **Ticket** filter field in the left panel (label "Ticket", placeholder e.g. `XYZ-1234`, a clear button, debounced like the search box). When set (non-empty): the package list is requested with `ticket`, so only packages with that ticket appear; when a package is expanded, its tree is requested with `ticket`, so only entities with that ticket (and the folders leading to them) appear; the asset search also sends `ticket`. Query keys include the ticket so caches do not mix. Clearing the field restores the normal views. The package count line reflects the filtered list.
- Entity details: show "Last change" (date, formatted like other dates in the app) and the tickets as small chips; clicking a chip sets the Ticket filter. Hidden when the asset has none.
- When a ticket filter is active and at least one package matches, show a button "Add all packages with this ticket to graph" (near the package count). It adds the seed `ticket:<TICKET>` through the existing add-to-graph mechanism (`selectionStore.requestAddToGraph` / graph store), so the graph shows the packages of the ticket with the packages they depend on / that depend on them, using only that ticket's entities as references. The status/toast text follows the style of `addPackageToGraph`. Graph hint text is updated if it mentions how to add packages.
- The graph store must keep `ticket:` seeds like `pkg:` seeds (persistence, "Clear graph", duplicates, request building) and must not treat them as package names (no label like `ticket:XYZ-1234` broken; show `Ticket XYZ-1234` in any list of seeds if the UI lists them).
- Mock mode (`?mockInventory=1`) keeps working: add a couple of mock tickets so the feature can be seen.
- Tests: ticket field sends the param and filters the list; tree request includes the ticket; chip click sets the filter; button appears only with an active filter and results, and adds the `ticket:` seed; graph seeds tests for the new token; themes untouched. Run all frontend checks (do not commit `tsbuildinfo`); commit.

## Task 5: Docs and end-to-end check

**Files:** `docs/LOCAL_FOLDER.md` (a "Change tickets" section: the convention, that it is the user's convention and not an IS format, how latest date/tickets are taken, how to search, graph option, backfill), `README.md` (one line), `docs/ARCHITECTURE.md` if it lists the data model. Then a live check: start the built app on port 8319 against a throwaway home and a synthetic folder with two packages whose flow `node.ndf` carry the screenshot-style comment (two different tickets, one entity with two lines), scan, and verify with curl (include the `X-Requested-With: wm-explorer` header on POSTs): the asset detail shows date and tickets, `packages?ticket=`, `tree?ticket=`, a `ticket:` graph request. Put the commands/results in your report. Run all checks of both suites; commit.
