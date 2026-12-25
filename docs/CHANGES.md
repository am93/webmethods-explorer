# Changes tab

Shows **which packages and entities were modified** in one commit or a range of commits of the git repository that
contains the scanned folder. It shows *that* something changed, not *what* changed (no file diffs).

The folder you scanned is always inside a git repository for this tab; if it is not, the tab says so and nothing
else is affected.

## Read-only, and git need not be installed

The repository is read with `dulwich` (pure Python, bundled with the app). The app never starts a `git` process, so
git does not have to be installed. It only reads: nothing is written under `.git` or the folder, no checkout, fetch,
gc or index refresh, and nothing goes over the network. Only the commits reachable from the checked-out `HEAD` are
shown; other branches are ignored.

## How to use

1. Switch to **Changes** with the toggle in the header (the other views keep their state while hidden).
2. The **commit list** (left) is a git-tree style history of the current branch, newest first, with the message,
   author and date of each commit. Merges are shown with their lanes. Filter by subject or first body line, sha, or
   author; *Load more*
   fetches older commits.
   - **Click** a commit: that commit alone, compared with its first parent (a merge shows what it brought in; a root
     commit is compared with the empty tree).
   - **Shift-click** a second commit (or **Shift+arrow keys**): a range. The range includes **both end commits** and
     everything between them. The result is the **net difference** from the parent of the older commit to the newer
     commit, so a file changed and changed back inside the range does not show up. The two clicks may come in either
     order. *Clear* drops the selection.
3. The **graph** (right) shows the result. Only dependencies **between changed packages/entities** are drawn.

## Package view and entity view

- **By package** (default): one box per changed package, with the number of changes. Open a package (double-click,
  the chevron, or Enter/Space) to show its changed entities inside it. *Expand all* / *Collapse all* do it for every
  package. An arrow between two packages stands for the entity-to-entity dependencies between their changed
  entities; its number is how many entity pairs.
- **By entity**: the same graph with every package open.
- The list on the right names every changed package with its entities, package-level files (for example
  `manifest.v3`), names renamed away, and the files that belong to no package. Clicking a row selects and zooms to
  the item. A scanned entity has an "Open in explorer" button.

An entity is added, modified, deleted or renamed. A rename is detected only when the new `node.ndf` is byte-for-byte
identical to a deleted one; there is no similarity detection, so a renamed and edited entity shows as one deleted
and one added entity.

## Ghost entities

A **ghost** (dashed box) is a changed entity the last scan does not know as alive: it was deleted in the selected
commits, or it was added/changed after the last scan, or the scan never saw it. Ghosts have no type and no "Open in
explorer" button. Ghosts that are not in the scan have no dependency arrows. An entity deleted in git that is still
alive in the last scan is marked as a ghost too, but keeps its arrows.

## Dependencies come from the last scan

Types and dependencies are **not** read from the selected commit; they come from the last finished scan of the
instance. The banner above the graph says so and shows the scan time. If the scan is older than the commits, or the
code was changed after it, arrows can be missing or stale: re-scan to refresh them. The stale-scan warning is cleared
only by a full or incremental scan, not by a single-package or code-only scan. Without a finished scan the
tab shows no history or graph: it asks you to run a scan first (with an "Open scans" button).

## Limits

| Limit | Value | Effect |
|---|---|---|
| Commit history walked | 50,000 commits | older commits are not listed (warning) |
| Changed files per selection | 20,000 | the rest is dropped, result marked truncated |
| Changed entities returned | 2,000 (sorted by package, name) | package totals stay complete; "n more not shown" |
| Entity dependencies returned | 10,000 | rest dropped, warning |
| Paths listed per package/entity | 20 | counts stay exact |
| Graph boxes/arrows drawn with the full layout | 150 boxes / 150 arrows (80 arrows while a package is open) | larger graphs use a plain grid with straight arrows; close packages for the full layout |

When the entity or dependency cap is hit, package arrows are computed **from the entity arrows that were
returned**, so they can be fewer than in a full result.

## Shallow and partial clones

In a shallow clone (`git clone --depth`) the history ends at the shallow boundary; the first commit there has no
parent the app can see, so its diff may be incomplete. In a partial clone (`--filter`) some objects are not
available locally. In both cases the app answers with a warning and, where it could not compare everything,
`complete: false`; it never fetches the missing data. Other warnings: no commits yet, the scanned folder is not in
`HEAD`, the folder was scanned before `HEAD`'s commit time, a range whose two ends are on different lines of a
merge.

API details: [API_CONTRACT.md](API_CONTRACT.md#changes-view--git-apiinstancesiidgit).
