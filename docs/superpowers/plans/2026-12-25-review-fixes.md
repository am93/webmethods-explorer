# Review fixes plan

Spec: docs/superpowers/specs/2026-12-25-review-findings.md (the finding numbers below refer to it).
Scope: defects 1-17. The spec's "Product improvements" are out of scope.

## Global Constraints
- TDD: write the failing test first and record the red and green output.
- Use temporary app homes and synthetic folders only. Never touch a real user database or app home.
- No new dependencies. Smallest change that fully fixes the finding.
- Update affected docs, frontend types and mocks in the same commit.
- Commit messages end with exactly:
  Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_0188upJ3cpwjWPNTBFNg61Sv
- Backend tests: from backend/, `python -m pytest -q` with the backend virtualenv; lint `python -m ruff check .`
- Frontend: from frontend/, `npx vitest run`, `npm run lint`, `npx tsc -b --noEmit` (or the package.json typecheck script).

### Task 1: Unreadable node.ndf keeps the known asset (finding 1)
When a node.ndf cannot be read or parsed, a full or incremental scan must reuse the existing live asset row(s) with the same package and qualified name: keep their type, metadata and outgoing dependencies, record the error status on them, and count their real keys as seen so they are not marked removed. Tests: full scan with a known asset broken; file restored with identical content clears the error status; a never-seen unreadable asset still becomes `unknown`.

### Task 2: Re-resolve references after removal (finding 2)
After `_mark_removed`, references that were ambiguous or unresolved only because the old copy was still alive must resolve, preferably in the same transaction as the removal. Cover: entity moved to another package; package renamed; unchanged callers whose edge already points at the removed copy; references saved by code analysis (saved between the current resolve and the removal). Test with a single full scan.

### Task 3: Release check warns about what it could not see (findings 4 and 2)
In services/release_check.py add aggregated warnings (with counts) for (a) new-ticket and pool entities with `references_error` or a non-ok extraction status, including unanalysed Java services, and (b) unresolved or ambiguous references that point at the new ticket's entities. The UI must show amber, not green, when either is present. Update RELEASE_CHECK.md.

### Task 4: Refresh release check and graph after a scan (finding 3)
When a scan finishes, invalidate the release-check queries (check the real query keys) and refetch the dependency graph if it shows the scanned instance. A refetch must not throw away nodes the user expanded or their view more than necessary.

### Task 5: Safe migrations (finding 7)
Before applying pending migrations to an existing database, take a copy with the existing `_sqlite_copy` (not for a new or up-to-date database; keep a bounded number). Recreate the search triggers idempotently at startup so already damaged databases heal. Do NOT try to make migrations transactional: PRAGMA foreign_keys=OFF is a no-op inside a transaction and table rebuilds could cascade-delete rows.

### Task 6: Safe restore (finding 8)
Reject a backup with an unknown schema revision when it is staged. Add cancel for a staged restore (API with the existing CSRF protection, and UI showing that one is staged). If the safety copy of the live database fails because it is damaged, move it aside together with its -wal and -shm files and continue; never delete it.

### Task 7: Edge counts not doubled (finding 6)
At depth 2+ with direction "both", entity-level and package-level edge counts must equal the depth-1 counts for the same edge.

### Task 8: Stale-scan warning in Changes (finding 10)
The "scan may be stale" check must be based on the last full or incremental scan, not single-package or code-only scans. Check every other user of the function you change.

### Task 9: Bounded database growth and faster dependency refresh (findings 9 and 16)
Grep code and docs to confirm nothing reads `asset_snapshot`; then stop writing it (keep the table). Keep `scan_error` rows only for the last 20 scans per instance (a named constant); scan rows themselves stay. Skip or make cheap the `reported_by` delete for sources that never report dependents, without changing results.

### Task 10: Main graph layout guard (finding 5)
Reuse the Changes view's size guard and grid fallback for the main dependency graph, so a large graph or a failed layout never leaves nodes stacked at (0,0) or freezes the tab. No new worker. Fix ARCHITECTURE.md's claim that ELK runs in a worker.

### Task 11: Backend, docs and CI lows (findings 11, 12, 17)
Deleting an instance while a scan is active returns 409. `~` in a folder path is expanded before it is stored. Add a Windows backend test job to push/PR CI; correct PACKAGING.md about the Linux release build; remove frontend/tsconfig.tsbuildinfo from git and ignore it.

### Task 12: Frontend lows (findings 11, 13, 14, 15)
Instance delete confirmation says the release ticket pool is deleted too. Late "Expand" responses are dropped if the instance or graph changed, and merges respect the node limit. The graph node menu opens from the keyboard, closes on Escape and moves focus. Add a React error boundary with a reload action.
