# Release check

Release dependency check: before a ticket joins a release, find out whether it touches, or depends on, packages and
entities that are already part of that release. The release is described by a **pool of reference tickets** (for
example the 10 tickets currently in the release); you then enter a **new ticket** and the app compares the two.

Tickets come from a flow's `node_comment`: the change lines (`2026-01-15: user: XYZ-1234: text`) and, as a fallback,
free-form tickets such as `TSK-1234` anywhere in the comment (see [LOCAL_FOLDER.md](LOCAL_FOLDER.md#change-tickets)); dependencies are the resolved dependencies of the scanned folder.
The view is read-only: it never changes the scanned folder, and the only thing it stores is the pool (in the app's own
database).

## How to use

1. Switch to **Release check** with the toggle in the header (the explorer keeps its state while hidden).
2. **Pool** (left): paste tickets separated by space, comma, semicolon or new line and press *Add to pool*. Invalid
   entries are listed and not added. Each ticket is a chip with a remove button; a warning icon marks a ticket for which
   no assets were found. *Clear pool* empties it. The pool is stored per instance (it survives restarts), at most 200
   tickets.
3. **New ticket**: type e.g. `XYZ-1234` and press Enter or *Check* (case-insensitive).
4. Read the result: a **summary line** (number of findings and how many pool packages are affected), any warnings,
   then the **List** or **Graph** tab. A green "No relation to the release pool" means zero findings **and** zero
   warnings (and every pool ticket has assets). With zero findings but a warning the line is amber instead, e.g.
   "Nothing to compare: no entity carries XYZ-123" or "No findings, but the check is incomplete (see warnings)".
   A caveat under the summary reminds that the check is based on change tickets found in `node_comment` and
   direct, resolved dependencies only.

## What is reported

Each finding names the new ticket's side (package, entity) and, for dependencies, the other end. One finding is reported
per entity pair, with the strongest applicable kind. A *pool entity* carries at least one pool ticket; a *pool package*
contains at least one pool entity.

| Kind | Severity | Meaning |
|---|---|---|
| `shared_entity` | 1 | The same entity carries the new ticket and a pool ticket (both changed it). |
| `depends_on_pool_entity` | 2 | An entity of the new ticket uses a pool entity. |
| `used_by_pool_entity` | 2 | A pool entity uses an entity of the new ticket: the release would be affected by the new ticket. |
| `depends_on_pool_package` | 3 | An entity of the new ticket uses an entity of a pool package that has no pool ticket itself. |
| `used_by_pool_package` | 3 | An entity of a pool package (no pool ticket) uses an entity of the new ticket. |
| `shared_package` | 4 | The new ticket has an entity in a pool package, without a direct dependency. |

## Graph

All pool packages are shown. Packages with a finding are highlighted (`match`, clickable: filters the list to that
package); the others are grayed out (`dimmed`, not clickable). A package of the new ticket that is not a pool package
but is on a dependency finding is shown with a dashed border (`new`), so every edge has two ends.

Edges are package pairs with the number of findings: **solid** = the new ticket uses the pool (`depends_on_*`), **dashed**
= the pool uses the new ticket (`used_by_*`). `shared_*` findings and dependencies inside one package draw no edge, they
only highlight the package. With no findings the grayed-out pool is shown.

## Warnings

* *the pool is empty* - add tickets first.
* *no assets carry XYZ-123* - the ticket is not in the scanned data (wrong ticket, or no change line or free-form mention names it).
* *new ticket is part of the pool* - it is compared against the pool without itself.
* *N unresolved references of the new ticket were not checked* - references that could not be resolved to an entity
  (built-ins, other servers, dynamic calls) cannot be compared.
* *N unresolved or ambiguous references to the new ticket's entities were not checked* - another entity names one of
  them, but the name could not be resolved (for example it exists in two packages), so that use is not compared.
* *not fully analysed, so calls may be missing: N entities of the new ticket, M of the pool* - extraction failed or was
  partial, or the calls could not be read (for example a Java service without code analysis).
* *N entities linked to the new ticket could not be read, so their tickets are unknown* - an entity the new ticket uses,
  or is used by, failed extraction (for example an unreadable `node.ndf` after a move), so it may belong to the pool.
* *truncated* - at most 5000 findings are listed (highest severity first); the summary and graph still cover all.

## Limits

* The result is only as good as the scan: dependencies the scanner cannot see (Java/C code, adapters, dynamic invokes)
  and unresolved references are not part of it. The warnings above count what is known to be missing, but only for
  entities of the new ticket and the pool and the unreadable entities directly linked to the new ticket (not other
  entities of pool packages), and not ambiguous references found by code analysis (those are not stored).
* An asset whose `node.ndf` was never readable has no known tickets or calls. It is warned about only when it is
  directly linked to the new ticket.
* Tickets exist only where `node_comment` names them: by the change-line convention (the team's own) **or** by the
  free-form fallback (exactly three upper-case letters, a dash and 1 to 6 digits, e.g. `TSK-1234`). An entity changed
  without either is invisible to the check; so is a free-form ticket of another shape (`AB-12`, `ABCD-12`, `tsk-12`).
* The comparison is by **tickets**, not by release contents: the app does not know what is actually deployed.
* Only **direct (one-hop)** dependencies are checked: new entity -> helper in a non-pool package -> pool entity is
  **not** reported (the helper's package is not a pool package, and the chain is not followed).
* The green "No relation to the release pool" requires zero findings **and** zero warnings (and no pool ticket without
  assets); any of the warnings above turns it into a neutral (amber) line; the other limits here are not detected.
* A dependency between two entities of the new ticket itself is ignored unless one of them also carries a pool ticket.
* Mutual dependencies between the same two entities at equal severity are shown once, as `depends_on_*`.
* Dependencies inside one package are listed but draw no edge.
* Pool: one per instance, at most 200 tickets, stored server-side.

API: `GET/PUT/POST /api/instances/{iid}/ticket-pool`, `DELETE .../ticket-pool/{ticket}`,
`GET /api/instances/{iid}/release-check?ticket=`, see [API_CONTRACT.md](API_CONTRACT.md).
