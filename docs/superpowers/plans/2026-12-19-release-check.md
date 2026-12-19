# Release check (ticket pool) - Implementation Plan

**Goal:** The user keeps a **pool of reference tickets** (e.g. the ~10 tickets of the current release) and then checks a **new ticket** against it: does the new ticket touch, or depend on, the packages/entities of the pool? Result as a list and as a graph, in a **separate view** that does not interfere with the existing explorer.

## Spec (the user's request, analysed)

Use case: *release dependency check* - before a ticket joins a release, find out whether it has any relation to the packages/entities that are currently in the release. Tickets come from the change lines already stored per asset (feature "change tickets": table `asset_ticket`, `repository.normalize_ticket`, `repository.ticket_asset_ids_query`).

Analysis - "using the same packages or entities" has four distinct meanings, all useful for a release check; the result reports each separately and labels it:

| Kind | Meaning | Severity (for sorting) |
|---|---|---|
| `shared_entity` | the **same entity** carries the new ticket and at least one pool ticket (both changed it) | 1 (highest) |
| `depends_on_pool_entity` | an entity of the new ticket **uses** (outgoing dependency) an entity that carries a pool ticket | 2 |
| `used_by_pool_entity` | an entity that carries a pool ticket **uses** an entity of the new ticket (the release would be affected by the new ticket) | 2 |
| `depends_on_pool_package` | an entity of the new ticket uses an entity of a **pool package** that does not itself carry a pool ticket | 3 |
| `used_by_pool_package` | an entity in a pool package (no pool ticket) uses an entity of the new ticket | 3 |
| `shared_package` | the new ticket has entities in a package that is a **pool package** (same package, different entities, no direct dependency) | 4 |

"Pool package" = a package that has at least one non-removed entity carrying a pool ticket. Dependencies are the resolved rows of the `dependency` table (`source_asset_id` -> `target_asset_id`, consumer -> dependency); unresolved rows are ignored (but counted as a warning if the source entity belongs to the new ticket: "N unresolved references of the new ticket were not checked"). Dependencies inside the same entity set are not double counted; an entity pair is reported once with the strongest applicable kind.

Graph: **all pool packages are shown**; packages that have a finding with the new ticket are **highlighted and enabled**, all others are **grayed out** (and not clickable). Packages of the new ticket that are not pool packages but take part in a dependency finding are shown too, in a distinct "new ticket" style, so the edges have two ends. Edges = aggregated findings between packages (new-ticket side -> pool side for `depends_on_*`, pool side -> new-ticket side for `used_by_*`; `shared_*` kinds draw no edge, they just highlight the package).

Rulings (made by the controller on the user's behalf; recorded for the user):
- The pool is stored **server-side per instance** (survives restarts), one pool per instance, max 200 tickets.
- A separate top-level **view "Release check"** (header toggle next to the existing UI), implemented in new files only; the existing explorer behaviour and tests stay untouched.
- Ticket text is validated `[A-Za-z][A-Za-z0-9]*-[0-9]{1,12}` (same shape the parser accepts), normalised upper-case; invalid -> 422 (API) / inline message (UI).
- The new ticket may also be in the pool: then every entity trivially "shares" with it - report a warning "new ticket is part of the pool" and compare it against the pool WITHOUT itself.

## Global Constraints

- The app is **read-only** (never modify the IS or the scanned folder); no passwords/secrets stored or logged; new endpoints sit behind the existing request guard (`X-Requested-With` on non-GET, Host check), no CORS; see `backend/app/security.py`, `docs/SECURITY.md`.
- Work in `/Users/devuser/Dev/wm-depends` on branch `feature/release-check`; commit each task; **never push, never run the release workflow**; never commit `frontend/tsconfig.tsbuildinfo` (`git checkout frontend/tsconfig.tsbuildinfo` after builds).
- Commit trailers (exact): `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_0188upJ64rB3SYTpwUSwcXkx`.
- Ports 8000/8001 belong to someone else; use e.g. 8320 with a throwaway `WM_EXPLORER_HOME` under `/private/tmp/claude-501/s/322408197292/scratchpad/`; stop only what you start.
- Backend checks (in `backend/`): `.venv/bin/ruff check .` (E501 110) and `.venv/bin/pytest -q -p no:cacheprovider` (baseline 261 passed, 1 skipped). Frontend (in `frontend/`): `npx tsc -b && npm run lint && npx vitest run && npm run build` (baseline 163 tests; no `--silent`).
- Alembic head is `0005`. SQLite + SQLAlchemy 2, pydantic v2, FastAPI; React 19 strict TS, @tanstack/react-query, @xyflow/react + elkjs (see `components/DependencyGraph/layout.ts`), Tailwind v4 with theme tokens (no hard-coded colours; graph styling tokens in `components/DependencyGraph/graphStyle.ts`).
- New code lives in new files/folders (`backend/app/api/release_check.py`, `backend/app/services/release_check.py`, `frontend/src/components/ReleaseCheck/`, `frontend/src/api/releaseApi.ts`); touching existing files is limited to registration (router, header view toggle, models, types). Existing tests must pass unchanged.
- No unbounded work: findings are capped (5000, `truncated: true`), queries chunked (<= 500 ids per IN), linear regex only.

## Task 1: Pool storage and API (backend)

**Files:** model `TicketPoolEntry` + migration `0006` (table `ticket_pool(instance_id FK ON DELETE CASCADE, ticket, added_at, PK (instance_id, ticket))`), `backend/app/api/release_check.py` (router, registered in `main.py`), `backend/app/services/release_check.py` (pool functions only in this task), tests `backend/tests/test_ticket_pool.py`; contract in `docs/API_CONTRACT.md`.

- `GET /api/instances/{iid}/ticket-pool` -> `{tickets: [{ticket, asset_count, package_count}], ...}` sorted by ticket; counts are non-removed assets/packages carrying the ticket (0 means "no assets found with this ticket" - the UI warns).
- `PUT /api/instances/{iid}/ticket-pool` body `{tickets: [str]}` replaces the pool (dedupe, normalise upper-case, validate pattern, max 200 -> 422 with a clear message naming the first invalid entry). `POST .../ticket-pool` body `{tickets}` adds; `DELETE .../ticket-pool/{ticket}` removes one (404 if absent is NOT an error: idempotent 204). Unknown instance -> 404.
- Tests: normalisation/dedupe, validation, 200 cap, counts, removed assets not counted, cascade on instance delete, guard (POST without `X-Requested-With` -> 403, as the test client default supplies it, so test with the override like `tests/test_security.py`), migration creates the table from head 0005.
- Run all backend checks; commit.

## Task 2: Release check computation and endpoint (backend)

**Files:** `backend/app/services/release_check.py` (computation), `backend/app/api/release_check.py` (endpoint), `backend/app/dependencies/schemas.py` or a new schema module for the response; tests `backend/tests/test_release_check.py`; contract doc.

- `GET /api/instances/{iid}/release-check?ticket=<NEW>` (ticket validated like Task 1; blank/invalid -> 422; pool empty -> 200 with empty findings and warning "the pool is empty"). The pool is the stored one for the instance.
- Response: `{ticket, pool: [str], summary: {shared_entity: n, depends_on_pool_entity: n, ..., total, conflicting_pool_packages: n, new_ticket_entities: n, new_ticket_packages: n}, findings: [Finding], graph: {nodes: [GNode], edges: [GEdge]}, warnings: [str], truncated: bool}`.
  - `Finding`: `{kind, severity, package, entity: {id, qualified_name, type, package, tickets}, other: {id|null, qualified_name|null, package, tickets}|null, pool_tickets: [str] (the pool tickets involved), relationship_type|null, direction: "uses"|"used_by"|null}`; `package` is the new ticket's side package; sorted by severity, then package, then names.
  - `GNode`: `{id: "pkg:<name>", package, role: "pool"|"new", state: "match"|"dimmed"|"new", pool_tickets: [str] (pool tickets with entities here), new_entity_count, finding_count}`: every pool package is a node (`state` = `match` if it has any finding with the new ticket else `dimmed`); a new-ticket package that is not a pool package is a node only when it is on a dependency finding (`role: "new"`, `state: "new"`); a package that is both pool and new-ticket is `role: "pool"`.
  - `GEdge`: `{source, target, kind, count}` package pair aggregated per kind (`depends_on_*` source = new-ticket package, target = pool package; `used_by_*` reversed). No edge for `shared_*`.
- Rules exactly as in the Spec table; an entity pair is reported once with the strongest kind; the new ticket compared against pool minus itself (warning if it was in the pool); removed assets excluded everywhere; unresolved references counted in a warning; no assets with the new ticket -> 200, empty findings, warning "no assets carry <T>".
- Efficiency: compute with set operations on ids loaded via the ticket helpers (new-ticket entity ids; pool entity ids; pool packages), dependency rows fetched with `source_asset_id IN (...)` / `target_asset_id IN (...)` in chunks of 500 using the existing indexes; findings capped at 5000 (`truncated`).
- Tests with a small seeded DB: one test per kind, strongest-kind-wins, both directions, new ticket also in pool (warning), removed assets, unresolved warning, dimmed vs match nodes, new-package node only when on an edge, empty pool, unknown ticket, invalid ticket 422, cap/truncated (monkeypatch the cap to 3), a larger synthetic case (5000 entities) finishing in < 3 s.
- Contract doc; run all backend checks; commit.

## Task 3: Frontend - Release check view, pool editor, list (no graph yet)

**Files (new):** `frontend/src/api/releaseApi.ts` (+ types), `frontend/src/components/ReleaseCheck/` (`index.tsx`, `PoolEditor.tsx`, `ResultList.tsx`, tests), mock data for `?mockRelease=1`; **registration only** in `App.tsx`/header: a view toggle "Explorer | Release check" (tablist, keyboard accessible) next to the existing header content; the explorer view is rendered exactly as before (keep it mounted-state-safe: switching away and back must not reset the explorer's graph seeds/selection - keep the explorer mounted and hide it with CSS/`hidden`, or prove the state survives).

- Release view layout: left column **Pool** (heading "Reference tickets (release pool)": a text area/chip input accepting several tickets at once separated by space/comma/semicolon/newline - paste a whole list; invalid entries listed inline and not added; chips with a remove button; per-chip warning icon+tooltip when `asset_count == 0` ("no assets found with this ticket"); "Clear pool" button (confirm); counts "N tickets, M packages"). Pool changes call the PUT/POST/DELETE API and invalidate queries. **New ticket** input (label "New ticket", placeholder `XYZ-1234`, Enter or button "Check"); result area: summary line (e.g. "3 conflicts: 1 shared entity, 2 dependencies; 2 of 7 pool packages affected"; a green "No relation to the release pool" state when `total == 0`, an amber warning list for `warnings`, a notice when `truncated`), then a **List / Graph** sub-tab switch (Graph tab is a placeholder in this task: "Graph view comes next" must NOT ship - render a small disabled tab only if Task 4 is not merged; Task 4 fills it).
- Result list: grouped by kind (headings with counts, collapsed/expanded state kept), each row shows package, entity (qualified name, type icon like elsewhere), arrow + other entity/package for dependencies, the pool tickets involved as chips (clickable -> sets nothing else; plain display), relationship type. Rows are real list items; keyboard focusable; an "Open in explorer" action on a row switches to the explorer view and selects that entity via the existing `selectionStore` (check its API; if it only supports selection by asset id use `entity.id`).
- States: loading, error (ApiError detail), empty pool ("Add tickets to the pool first"), empty result. Instance comes from the existing selection store (`useSelection`); changing the instance resets the new-ticket result.
- Tests: pool parsing of pasted text (separators, dupes, invalid), API calls (PUT/POST/DELETE bodies, `X-Requested-With` is already added by `request`), list grouping/sorting, states, view toggle keeps explorer state, mock mode works. Run frontend checks; commit.

## Task 4: Frontend - Release graph

**Files (new):** `frontend/src/components/ReleaseCheck/ReleaseGraph.tsx` (+ node component, layout glue, tests); wire into the Graph sub-tab of Task 3.

- Render `graph.nodes/edges` of the response with @xyflow/react and the existing ELK layout helper (read `DependencyGraph/layout.ts`; reuse the function if its signature allows, otherwise a thin local wrapper - do not change the existing graph components' behaviour). Own node type: package box with name, pool tickets (small chips, max 3 + "+n"), badge with finding count.
- States by theme tokens (add tokens to `graphStyle.ts` only if needed, keep dark/light/Catppuccin working - check the existing token names and the themes test): `match` = highlighted (accent border/fill, full opacity, enabled: hover/click selects and highlights its list rows, focusable), `dimmed` = grayed out (reduced opacity via the existing `dimOpacity` token, not clickable, `aria-disabled`, no hover effect), `new` = distinct style (e.g. dashed border) for new-ticket-only packages. Edges coloured by kind family (depends_on = outgoing style, used_by = incoming style; labels show counts), dimmed nodes have no edges by construction. Legend (small, below graph): Match / Not affected / New ticket package.
- Selection sync: clicking a `match` node filters/highlights its rows in the List tab (and switching to List shows them highlighted); clicking a list row's package highlights the node. Fit-to-view on load, zoom/pan controls (as the existing graph).
- Layout must not overlap boxes for ~40 pool packages (nodes sized by `fitWidth` from `DependencyGraph/textFit.ts` if reusable).
- Tests: node states (match/dimmed/new classes and aria), dimmed not selectable, legend, selection sync with the list, empty graph message, mock data. Screenshot optional (headless Chromium in the scratchpad `pw` folder, see earlier scripts). Run frontend checks; commit.

## Task 5: Docs and end-to-end check

**Files:** `docs/RELEASE_CHECK.md` (new: purpose, the six kinds and severities, how pool/new ticket are used, graph states, limits: depends on resolved dependencies and on the change lines being maintained in `node_comment`; ticket in the pool and the new ticket are compared by tickets, not by release content), `README.md` (one line), `docs/ARCHITECTURE.md` (data model: `ticket_pool`), `docs/API_CONTRACT.md` if not complete, `docs/SECURITY.md` only if something changes.
Live check: build the frontend, start the app on port 8320 with a throwaway home and a synthetic folder of 4-5 packages whose flows carry change lines with several tickets and call each other across packages (scenario with every kind: shared entity, dependency to a pool entity, dependency to a pool package entity without a pool ticket, reverse dependency, shared package only, a pool package not related at all). Via curl (POSTs with `X-Requested-With: wm-explorer`): create the pool (`PUT`), `GET ticket-pool`, `GET release-check?ticket=` for several new tickets and record the real outputs (kinds found, graph node states); delete a ticket from the pool and recheck. Headless-browser screenshot of the Release check view (list and graph) with no console errors and no CSP violations. Run all checks of both suites; commit.
