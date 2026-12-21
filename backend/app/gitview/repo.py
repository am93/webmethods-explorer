"""Read-only git reader for the "Changes" view, built on dulwich (no git executable needed).

Strictly read-only toward the repository: only refs, config, the ``shallow`` file and objects are read;
nothing under ``.git`` is written (no index refresh, no object/pack writes, no lock files). Every
:class:`GitRepository` must be closed (use it as a context manager) because dulwich keeps pack files open.

Path conventions: every path returned by this module is POSIX-style and relative to the *scanned folder*
(not to the repository root). The scanned folder's position inside the repository is ``prefix``.

Design notes (see the feasibility report of the Changes tab):
* dulwich's path-filtered walker drops merge commits and its rename detector reports bogus copies for
  boilerplate-similar ``node.ndf`` files, so this module does its own parent walk and diffs with renames off.
* A single commit is compared with its first parent (so a merge shows what it brought in); a true root commit
  with the empty tree; a shallow-boundary commit (or one whose parent object is missing) is *not*
  compared with the empty tree: it yields no changes and a warning instead of a misleading "everything added".
* A range ``A..B`` is the net difference of the two trees (a change reverted inside the range disappears).
"""

from __future__ import annotations

import glob
import heapq
import os
import re
import stat
import threading
import unicodedata
from collections import OrderedDict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone

from dulwich.diff_tree import CHANGE_ADD, CHANGE_DELETE, CHANGE_MODIFY, tree_changes
from dulwich.errors import ChecksumMismatch, NotGitRepository, ObjectFormatException
from dulwich.objects import Commit, Tree
from dulwich.repo import InvalidWorktreeConfiguration, Repo, UnsupportedExtension, UnsupportedVersion

MAX_WALK = 50_000  # commits read from HEAD at most; older history is reported as truncated
DEFAULT_LIMIT = 200
MAX_LIMIT = 1000
MAX_CHANGES = 20_000  # changed paths returned by one diff at most (ChangeSet.truncated when cut)
EMPTY_TREE = "EMPTY"  # ``from_sha`` sentinel: compare with the empty tree (all of ``to_sha`` is added)
_HISTORY_CACHE_SIZE = 4
_MAX_MESSAGE = 4096  # bytes of each commit message decoded (only subject + first body line are kept)
_MAX_KEPT_MESSAGE = 1024  # characters kept per commit in the history cache (subject + first body line)
_MAX_TREE_CACHE = 50_000  # tree objects memoised per GitRepository (one request)

_FULL_SHA = re.compile(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$")
_ABBREV_SHA = re.compile(r"^[0-9a-f]{4,64}$")
_AUTHOR = re.compile(rb"^(.*?)\s*<([^>]*)>")


# --------------------------------------------------------------------------------------------- errors


class GitViewError(Exception):
    """Base error; ``code`` is a stable machine-readable reason."""

    code = "git_error"


class NotARepository(GitViewError):
    code = "not_a_repo"


class UnsupportedRepository(GitViewError):
    """dulwich refuses the repository (unknown ``extensions.*`` key, format version, bad worktree config)."""

    code = "unsupported_repo"


class BadRevision(GitViewError):
    code = "bad_revision"


class InvalidArgument(GitViewError):
    code = "invalid_argument"


class MissingObjects(GitViewError):
    """An object needed for the answer is not in the local object store (partial clone, corruption)."""

    code = "missing_objects"


# --------------------------------------------------------------------------------------------- results


@dataclass(frozen=True)
class GitWarning:
    code: str
    message: str


@dataclass(frozen=True)
class RepoStatus:
    is_repo: bool
    prefix: str = ""  # scanned folder relative to the repository root, POSIX, "" = the root itself
    head: str | None = None  # None for an unborn branch (empty repository)
    branch: str | None = None  # short branch name, None when detached
    detached: bool = False
    shallow: bool = False
    partial: bool = False
    error: str | None = None  # GitViewError.code when is_repo is False
    warnings: tuple[GitWarning, ...] = ()


@dataclass(frozen=True)
class CommitInfo:
    sha: str
    short: str
    subject: str
    body_first_line: str
    author: str  # name only (no e-mail)
    date: str  # author date, ISO 8601 with the author's UTC offset
    parents: tuple[str, ...]  # as recorded in the commit (may name objects absent from a shallow clone)
    touches_folder: bool | None  # tree of the scanned folder differs from the first parent; None = unknown
    shallow: bool  # shallow-clone boundary: parents are not available locally


@dataclass(frozen=True)
class CommitPage:
    items: tuple[CommitInfo, ...]
    total: int  # matching commits in the (possibly truncated) walk
    offset: int
    has_more: bool
    truncated: bool  # history walk stopped at MAX_WALK or at missing objects
    warnings: tuple[GitWarning, ...] = ()


@dataclass(frozen=True)
class FileChange:
    path: str  # relative to the scanned folder
    status: str  # "added" | "modified" | "deleted"
    old_sha: str | None
    new_sha: str | None


@dataclass(frozen=True)
class ChangeSet:
    from_sha: str | None  # base actually compared (first parent for a single commit; None = empty tree)
    to_sha: str
    changes: tuple[FileChange, ...]
    complete: bool  # False when the diff could not be computed (shallow boundary, missing objects)
    warnings: tuple[GitWarning, ...] = ()
    truncated: bool = False  # more than MAX_CHANGES paths changed; ``changes`` holds the first ones by path


@dataclass(frozen=True)
class _Rec:
    sha: str
    parents: tuple[str, ...]
    commit_time: int
    author_time: int
    author_tz: int
    author: str
    email: str
    message: str


_Missing = MissingObjects  # internal alias; a GitViewError, so it never escapes the API as anything else
_CORRUPT = (KeyError, MissingObjects, ObjectFormatException, ChecksumMismatch)


_TRUNCATED_HINT = (
    "{what} as far as it is listed: the branch history was truncated (too many commits, a shallow or "
    "partial clone), so the commit may lie beyond the listed part."
)

_STATUS = {CHANGE_ADD: "added", CHANGE_DELETE: "deleted", CHANGE_MODIFY: "modified"}

# Extensions that only matter to writers / fetchers; safe to ignore when reading existing objects.
# dulwich refuses every extension it does not implement, which would reject e.g. partial clones made by git
# versions that write ``extensions.partialClone``.
_READ_SAFE_EXTENSIONS = frozenset({b"partialclone", b"preciousobjects", b"noop"})


class _ReadOnlyRepo(Repo):
    """dulwich Repo that tolerates read-irrelevant extensions (the edited config is never written back)."""

    ignored_extensions: frozenset[bytes] = frozenset()

    def get_config(self):  # type: ignore[override]
        config = super().get_config()
        try:
            section = config[(b"extensions",)]
        except KeyError:
            return config
        ignored = {name.lower() for name in list(section.keys()) if name.lower() in _READ_SAFE_EXTENSIONS}
        for name in [n for n in list(section.keys()) if n.lower() in ignored]:
            del section[name]
        if ignored:
            self.ignored_extensions = frozenset(ignored)
        return config


_history_cache: OrderedDict[tuple, tuple[tuple[_Rec, ...], bool, tuple[GitWarning, ...]]] = OrderedDict()
_history_lock = threading.Lock()
_walk_locks: dict[tuple, threading.Lock] = {}  # single flight: one walk per cache key at a time


def _warn_shallow() -> GitWarning:
    return GitWarning(
        "shallow",
        "The repository is a shallow clone: history is truncated and the oldest available commits "
        "cannot be compared with their parents.",
    )


# --------------------------------------------------------------------------------------------- opening


def open_repository(folder: str | os.PathLike[str]) -> GitRepository:
    """Open the repository containing ``folder`` (searching parent directories), read-only.

    Raises NotARepository / UnsupportedRepository. Use the result as a context manager.
    """
    real = os.path.realpath(os.fspath(folder))
    if not os.path.isdir(real):
        raise NotARepository("The folder does not exist.")
    try:
        repo = _ReadOnlyRepo.discover(real)
    except NotGitRepository as exc:
        raise NotARepository("The folder is not inside a git repository.") from exc
    except UnsupportedExtension as exc:
        raise UnsupportedRepository(
            f"The git repository uses an extension that cannot be read ({_extension_name(exc)})."
        ) from exc
    except UnsupportedVersion as exc:
        raise UnsupportedRepository("The git repository uses an unsupported format version.") from exc
    except InvalidWorktreeConfiguration as exc:
        raise UnsupportedRepository("The git repository has an invalid worktree configuration.") from exc
    except Exception as exc:  # noqa: BLE001 - malformed config/gitfile (ValueError, FileFormatException, OSError...)
        # Fixed text on purpose: dulwich messages may quote file contents or paths.
        raise UnsupportedRepository(
            "The git repository could not be read: its configuration or metadata is damaged or unsupported."
        ) from exc
    try:
        if not os.path.isdir(repo.controldir()) or not os.path.isdir(
            os.path.join(repo.commondir(), "objects")
        ):
            # e.g. a ``.git`` file (submodule / worktree) pointing to a git dir that no longer exists
            raise NotARepository("The folder's git metadata points to a repository that does not exist.")
        if repo.bare:
            raise NotARepository("The folder is inside a bare git repository (no working tree).")
        top = os.path.realpath(repo.path)
        try:
            rel = os.path.relpath(real, top)
        except ValueError as exc:  # different drives on Windows
            raise NotARepository("The folder is not inside the repository's working tree.") from exc
        if rel == os.pardir or rel.startswith(os.pardir + os.sep) or os.path.isabs(rel):
            raise NotARepository("The folder is not inside the repository's working tree.")
        parts = () if rel == os.curdir else tuple(rel.split(os.sep))
        if ".git" in parts:
            raise NotARepository("The folder is inside the .git directory.")
        return GitRepository(repo, parts)
    except BaseException:
        repo.close()
        raise


def _extension_name(exc: UnsupportedExtension) -> str:
    """Only the extension's name (letters, digits, ``.-_``, at most 40 chars) - never a value or a path."""
    raw = str(exc.args[0]) if exc.args else ""
    name = re.match(r"[A-Za-z0-9._-]{1,40}", raw.strip())
    return name.group(0) if name else "unknown"


def repo_status(folder: str | os.PathLike[str]) -> RepoStatus:
    """Like ``open_repository(folder).status()`` but never raises for repository-level problems."""
    try:
        with open_repository(folder) as gr:
            return gr.status()
    except GitViewError as exc:
        return RepoStatus(is_repo=False, error=exc.code, warnings=(GitWarning(exc.code, str(exc)),))


# --------------------------------------------------------------------------------------------- repository


class GitRepository:
    def __init__(self, repo: _ReadOnlyRepo, folder_parts: tuple[str, ...]) -> None:
        self._repo = repo
        self._parts = folder_parts
        self._prefix: bytes | None = None
        self._prefix_warnings: tuple[GitWarning, ...] = ()
        self._shallow_set: frozenset[str] | None = None
        # per-instance (= per request) memo of tree lookups; objects are immutable, so this is always valid
        self._prefix_tree_memo: dict[str, bytes | None] = {}
        self._tree_memo: dict[bytes, Tree] = {}
        self._file_memo: dict[tuple[str, str], bool] = {}

    # -- lifecycle

    def close(self) -> None:
        self._repo.close()

    def __enter__(self) -> GitRepository:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # -- basic facts

    def _head(self) -> tuple[str | None, str | None, bool]:
        """(head sha, branch short name, detached).

        Detached only when HEAD itself holds a commit id. A missing / unreadable / malformed HEAD gives
        ``(None, None, False)`` (see :meth:`status`, warning ``head_unreadable``); an unborn branch gives
        ``(None, <branch>, False)``.
        """
        try:
            raw = self._repo.refs.read_ref(b"HEAD")
            if not raw:
                return None, None, False
            raw = raw.strip()
            if raw.startswith(b"ref: "):
                chain, sha = self._repo.refs.follow(b"HEAD")
                if not chain:
                    return None, None, False
                branch = chain[-1].decode("utf-8", "replace").removeprefix("refs/heads/")
                head = sha.decode("ascii", "replace").lower() if sha else None
                return (head if head and _FULL_SHA.match(head) else None), branch, False
            head = raw.decode("ascii", "replace").lower()
            return (head, None, True) if _FULL_SHA.match(head) else (None, None, False)
        except Exception:  # noqa: BLE001 - symref loop / unreadable ref
            return None, None, False

    def _shallow(self) -> frozenset[str]:
        """Shallow boundary commits. Read from the common dir too (linked worktrees keep it there)."""
        if self._shallow_set is None:
            out: set[str] = set()
            for base in {self._repo.controldir(), self._repo.commondir()}:
                try:
                    with open(os.path.join(base, "shallow"), "rb") as f:
                        for line in f:
                            line = line.strip()
                            if line:
                                out.add(line.decode("ascii", "replace").lower())
                except OSError:
                    pass
            self._shallow_set = frozenset(out)
        return self._shallow_set

    def _partial(self) -> bool:
        if b"partialclone" in getattr(self._repo, "ignored_extensions", frozenset()):
            return True
        try:
            config = self._repo.get_config()
            for section in config.sections():
                if len(section) == 2 and section[0] == b"remote":
                    if config.get_boolean(section, b"promisor", False):
                        return True
        except Exception:  # noqa: BLE001 - unreadable config: fall back to the pack marker files
            pass
        pack_dir = os.path.join(self._repo.commondir(), "objects", "pack")
        return bool(glob.glob(os.path.join(glob.escape(pack_dir), "*.promisor")))

    def _obj(self, sha: str | bytes):
        key = sha.encode("ascii") if isinstance(sha, str) else sha
        try:
            return self._repo.object_store[key]
        except KeyError as exc:
            raise _Missing("A git object is not available locally.") from exc

    @property
    def prefix(self) -> str:
        return self._resolve_prefix().decode("utf-8", "surrogateescape")

    def _resolve_prefix(self) -> bytes:
        """Scanned folder relative to the repo root, spelled as in the HEAD tree.

        realpath does not normalise case (macOS/Windows) or Unicode form (macOS NFD), but tree lookups are
        exact, so each component is matched case/Unicode-insensitively against HEAD when the exact name is
        absent.
        """
        if self._prefix is not None:
            return self._prefix
        parts = [p.encode("utf-8", "surrogateescape") for p in self._parts]
        warnings: list[GitWarning] = []
        resolved: list[bytes] = []
        head, _, _ = self._head()
        tree_id: bytes | None = None
        if head and parts:
            try:
                c = self._obj(head)
                tree_id = c.tree if isinstance(c, Commit) else None
            except _CORRUPT:
                tree_id = None
        for i, name in enumerate(parts):
            if tree_id is None:
                resolved.extend(parts[i:])
                break
            try:
                tree = self._obj(tree_id)
            except _CORRUPT:
                resolved.extend(parts[i:])
                break
            if not isinstance(tree, Tree):
                resolved.extend(parts[i:])
                break
            entry_name = name if name in tree else _match_insensitive(tree, name)
            if entry_name is None:
                warnings.append(
                    GitWarning("folder_not_in_head", "The scanned folder is not part of the current commit.")
                )
                resolved.extend(parts[i:])
                break
            resolved.append(entry_name)
            mode, sha = tree[entry_name]
            tree_id = sha if stat.S_ISDIR(mode) else None
        self._prefix = b"/".join(resolved)
        self._prefix_warnings = tuple(warnings)
        return self._prefix

    def _tree(self, tree_id: bytes) -> Tree | None:
        """Tree object (memoised for this instance); None when the id names something else."""
        tree = self._tree_memo.get(tree_id)
        if tree is None:
            obj = self._obj(tree_id)
            if not isinstance(obj, Tree):
                return None
            if len(self._tree_memo) >= _MAX_TREE_CACHE:
                self._tree_memo.clear()
            self._tree_memo[tree_id] = tree = obj
        return tree

    def _prefix_tree(self, commit_sha: str) -> bytes | None:
        """Tree id of the scanned folder in ``commit_sha`` (None if the folder is absent there). Memoised."""
        if commit_sha in self._prefix_tree_memo:
            return self._prefix_tree_memo[commit_sha]
        c = self._obj(commit_sha)
        if not isinstance(c, Commit):
            raise BadRevision("Not a commit.")
        tree_id: bytes | None = c.tree
        prefix = self._resolve_prefix()
        for name in prefix.split(b"/") if prefix else ():
            tree = self._tree(tree_id)  # type: ignore[arg-type]
            if tree is None or name not in tree:
                tree_id = None
                break
            mode, sha = tree[name]
            if not stat.S_ISDIR(mode):
                tree_id = None
                break
            tree_id = sha
        self._prefix_tree_memo[commit_sha] = tree_id
        return tree_id

    def has_file(self, commit_sha: str, path: str) -> bool:
        """Whether ``path`` (relative to the scanned folder, POSIX, exact case) is a file in ``commit_sha``.

        False for a missing folder/file, a directory, an unknown commit or unavailable objects (never raises
        for those). Used to tell an asset directory (holds ``node.ndf``) from a plain folder.
        """
        if not isinstance(commit_sha, str) or not isinstance(path, str) or not _FULL_SHA.match(commit_sha):
            return False
        key = (commit_sha, path)
        hit = self._file_memo.get(key)
        if hit is None:
            hit = self._file_memo[key] = self._has_file(commit_sha, path)
        return hit

    def _has_file(self, commit_sha: str, path: str) -> bool:
        try:
            tree_id = self._prefix_tree(commit_sha)
            names = [n.encode("utf-8", "surrogateescape") for n in path.split("/") if n]
            if tree_id is None or not names:
                return False
            for i, name in enumerate(names):
                tree = self._tree(tree_id)
                if tree is None or name not in tree:
                    return False
                mode, tree_id = tree[name]
                if stat.S_ISDIR(mode) != (i < len(names) - 1):
                    return False
            return stat.S_ISREG(mode)
        except (BadRevision, ValueError, *_CORRUPT):
            return False

    def status(self) -> RepoStatus:
        head, branch, detached = self._head()
        prefix = self.prefix
        shallow = bool(self._shallow())
        partial = self._partial()
        warnings = list(self._prefix_warnings)
        if head is None and branch is None:
            warnings.append(
                GitWarning("head_unreadable", "The repository's current commit (HEAD) cannot be read.")
            )
        elif head is None:
            warnings.append(GitWarning("no_commits", "The current branch has no commits yet."))
        if shallow:
            warnings.append(_warn_shallow())
        if partial:
            warnings.append(
                GitWarning(
                    "partial",
                    "The repository is a partial clone: some objects are not available locally and are "
                    "never downloaded.",
                )
            )
        return RepoStatus(
            is_repo=True,
            prefix=prefix,
            head=head,
            branch=branch,
            detached=detached,
            shallow=shallow,
            partial=partial,
            warnings=tuple(warnings),
        )

    # -- history

    def _history(self, head: str) -> tuple[tuple[_Rec, ...], bool, tuple[GitWarning, ...]]:
        shallow = self._shallow()
        key = (os.path.realpath(self._repo.commondir()), head, shallow, MAX_WALK)
        with _history_lock:
            hit = _history_cache.get(key)
            if hit is not None:
                _history_cache.move_to_end(key)
                return hit
            walk_lock = _walk_locks.setdefault(key, threading.Lock())
        with walk_lock:  # concurrent first requests for the same history wait for one walk
            with _history_lock:
                hit = _history_cache.get(key)
                if hit is not None:
                    return hit
            try:
                result = self._walk(head, shallow)
                with _history_lock:
                    _history_cache[key] = result
                    _history_cache.move_to_end(key)
                    while len(_history_cache) > _HISTORY_CACHE_SIZE:
                        _history_cache.popitem(last=False)
            finally:
                with _history_lock:
                    _walk_locks.pop(key, None)
        return result

    def _walk(
        self, head: str, shallow: frozenset[str]
    ) -> tuple[tuple[_Rec, ...], bool, tuple[GitWarning, ...]]:
        """All commits reachable from HEAD (all parents), newest first, never a parent before its child.

        Own walk on purpose: dulwich's path-filtered walker drops merge commits.
        """
        warnings: list[GitWarning] = []
        missing = False
        recs: dict[str, _Rec] = {}
        heap: list[tuple[int, str, _Rec]] = []
        seen: set[str] = set()

        def push(sha: str) -> None:
            nonlocal missing
            if sha in seen:
                return
            seen.add(sha)
            try:
                c = self._obj(sha)
                if isinstance(c, Commit):
                    heapq.heappush(heap, (-c.commit_time, sha, _record(sha, c)))
            except _CORRUPT:
                missing = True

        push(head)
        while heap and len(recs) < MAX_WALK:
            _, sha, rec = heapq.heappop(heap)
            recs[sha] = rec
            if sha in shallow:
                continue
            for p in rec.parents:
                push(p)
        truncated = bool(heap)
        if truncated:
            warnings.append(
                GitWarning(
                    "history_truncated", f"Only the newest {MAX_WALK} commits of the branch are listed."
                )
            )
        if missing:
            truncated = True
            warnings.append(
                GitWarning(
                    "missing_objects", "Some commits are not available locally; history is incomplete."
                )
            )

        # Kahn's algorithm: a commit becomes ready when all its (walked) children were emitted;
        # among ready commits the newest committer date wins, ties broken by sha (deterministic).
        pending = dict.fromkeys(recs, 0)
        for rec in recs.values():
            if rec.sha in shallow:
                continue
            for p in set(rec.parents):
                if p in pending:
                    pending[p] += 1
        ready = [(-r.commit_time, r.sha) for r in recs.values() if pending[r.sha] == 0]
        heapq.heapify(ready)
        ordered: list[_Rec] = []
        while ready:
            _, sha = heapq.heappop(ready)
            rec = recs[sha]
            ordered.append(rec)
            if sha in shallow:
                continue
            for p in set(rec.parents):
                if p in pending:
                    pending[p] -= 1
                    if pending[p] == 0:
                        heapq.heappush(ready, (-recs[p].commit_time, p))
        return tuple(ordered), truncated, tuple(warnings)

    def _touches(self, rec: _Rec) -> bool | None:
        if rec.sha in self._shallow():
            return None
        try:
            mine = self._prefix_tree(rec.sha)
            if not rec.parents:
                return mine is not None
            return mine != self._prefix_tree(rec.parents[0])
        except (GitViewError, *_CORRUPT):
            return None

    def commits(
        self,
        limit: int = DEFAULT_LIMIT,
        offset: int = 0,
        *,
        after: str | None = None,
        text: str | None = None,
        author: str | None = None,
        since: datetime | None = None,
        until: datetime | None = None,
        with_touches: bool = True,
    ) -> CommitPage:
        """Commits of the current branch (everything reachable from HEAD, merges included).

        Order: newest committer date first, never a parent before its child. Filters apply before paging:
        ``text`` = case-insensitive substring of the message or a sha prefix; ``author`` = substring of the
        author name or e-mail; ``since``/``until`` = inclusive bounds on the author date (naive = UTC).
        ``after`` = sha of the last commit already shown (cursor; overrides ``offset``).
        """
        limit = max(1, min(_as_int(limit, "limit"), MAX_LIMIT))
        offset = max(0, _as_int(offset, "offset"))
        head, _, _ = self._head()
        shallow = self._shallow()
        base_warnings = [_warn_shallow()] if shallow else []
        if head is None:
            return CommitPage(items=(), total=0, offset=0, has_more=False, truncated=False)
        recs, truncated, walk_warnings = self._history(head)

        needle = text.strip().casefold() if text and text.strip() else None
        who = author.strip().casefold() if author and author.strip() else None
        lo = _epoch(since)
        hi = _epoch(until)

        def keep(r: _Rec) -> bool:
            if needle is not None and needle not in r.message.casefold() and not r.sha.startswith(needle):
                return False
            if who is not None and who not in r.author.casefold() and who not in r.email.casefold():
                return False
            if lo is not None and r.author_time < lo:
                return False
            if hi is not None and r.author_time > hi:
                return False
            return True

        filtered = [r for r in recs if keep(r)]
        if after is not None:
            if not isinstance(after, str):
                raise BadRevision("Invalid cursor.")
            cursor = after.strip().lower()
            idx = next((i for i, r in enumerate(filtered) if r.sha == cursor), None)
            if idx is None:
                raise BadRevision("Unknown cursor commit.")
            offset = idx + 1
        page = filtered[offset : offset + limit]
        items = tuple(_info(r, self._touches(r) if with_touches else None, r.sha in shallow) for r in page)
        return CommitPage(
            items=items,
            total=len(filtered),
            offset=offset,
            has_more=offset + limit < len(filtered),
            truncated=truncated,
            warnings=tuple(base_warnings) + walk_warnings,
        )

    def resolve(self, rev: str) -> str:
        """``HEAD``, a full sha, or an abbreviated sha unique on the current branch -> full commit sha."""
        if not isinstance(rev, str):
            raise BadRevision("Invalid revision.")
        value = rev.strip()
        if value == "HEAD":
            head, _, _ = self._head()
            if head is None:
                raise BadRevision("The current branch has no commits.")
            return head
        value = value.lower()
        if _FULL_SHA.match(value):
            try:
                obj = self._obj(value)
            except _CORRUPT as exc:
                raise BadRevision("Unknown commit.") from exc
            if not isinstance(obj, Commit):
                raise BadRevision("Not a commit.")
            return value
        if not _ABBREV_SHA.match(value):
            raise BadRevision("Invalid revision.")
        head, _, _ = self._head()
        if head is None:
            raise BadRevision("Unknown commit.")
        recs, truncated, _ = self._history(head)
        matches = [r.sha for r in recs if r.sha.startswith(value)]
        if len(matches) > 1:
            raise BadRevision("Ambiguous abbreviated commit id.")
        if not matches:
            raise BadRevision(
                _TRUNCATED_HINT.format(what="Unknown commit") if truncated else "Unknown commit."
            )
        return matches[0]

    def order_range(self, a: str, b: str) -> tuple[str, str, bool]:
        """Order two commits of the current branch for :meth:`changed_range`: ``(older, newer, ancestor)``.

        Both ends must be on the current branch's (possibly truncated) history, else BadRevision. ``older`` is
        the one listed later in :meth:`commits` order (the order is topological, so an ancestor is always
        older); the two may arrive in any order. ``ancestor`` tells whether ``older`` is an ancestor of (or
        equal to) ``newer``; two commits on parallel lines of a merge are not, and the net difference is then
        still well defined (base = first parent of ``older``) but also undoes what only ``older``'s line did.
        """
        sa, sb = self.resolve(a), self.resolve(b)
        head, _, _ = self._head()
        if head is None:
            raise BadRevision("The current branch has no commits.")
        recs, truncated, _ = self._history(head)
        pos = {r.sha: i for i, r in enumerate(recs)}
        if sa not in pos or sb not in pos:
            if truncated:
                raise BadRevision(_TRUNCATED_HINT.format(what="The commit is not on the current branch"))
            raise BadRevision("The commit is not on the current branch.")
        older, newer = (sa, sb) if pos[sa] >= pos[sb] else (sb, sa)
        if older == newer:
            return older, newer, True
        by_sha = {r.sha: r for r in recs}
        shallow = self._shallow()
        seen = {newer}
        stack = [newer]
        while stack:  # bounded by the walked history (MAX_WALK commits)
            sha = stack.pop()
            if sha == older:
                return older, newer, True
            rec = by_sha.get(sha)
            if rec is None or sha in shallow:
                continue
            for p in rec.parents:
                if p not in seen and p in by_sha and pos[p] <= pos[older]:
                    seen.add(p)
                    stack.append(p)
        return older, newer, False

    def commit_time(self, sha: str) -> int | None:
        """Committer time (epoch seconds) of a commit, None when unavailable."""
        try:
            c = self._obj(sha)
        except (ValueError, *_CORRUPT):
            return None
        return int(c.commit_time) if isinstance(c, Commit) else None

    # -- diff

    def changed_paths(self, from_sha: str | None, to_sha: str) -> ChangeSet:
        """Files changed under the scanned folder (renames off) between two states.

        ``from_sha``:
        * ``None`` - the single commit ``to_sha`` against its first parent (a merge shows what it brought in;
          a root commit is compared with the empty tree; a shallow-boundary commit gives an incomplete result
          with a ``shallow_boundary`` warning);
        * :data:`EMPTY_TREE` - against the empty tree (everything in ``to_sha`` is added);
        * a revision - the net difference ``from_sha`` -> ``to_sha`` (both are *states*; the changes made by
          ``from_sha`` itself are not included - use :meth:`changed_range` for "commits A..B inclusive").
        """
        to = self.resolve(to_sha)
        if from_sha is None:
            return self._diff_from_parent_of(to, to)
        if from_sha == EMPTY_TREE:
            return self._diff(None, to)
        return self._diff(self.resolve(from_sha), to)

    def changed_range(self, older: str, newer: str) -> ChangeSet:
        """Net changes made by the selected commits ``older`` .. ``newer``, *both ends included*.

        This is how the UI defines a range: base = the first parent of ``older`` (so the changes made by
        ``older`` itself count), target = ``newer``. If ``older`` is a root commit the base is the empty tree;
        if it is a shallow-boundary commit (parent not available) the result is incomplete with a
        ``shallow_boundary`` warning. ``older == newer`` is the same as a single commit. The two ends are not
        required to be ordered or related; the result is always the tree difference base -> newer.
        """
        return self._diff_from_parent_of(self.resolve(older), self.resolve(newer))

    def _diff_from_parent_of(self, commit: str, to: str) -> ChangeSet:
        """Diff from the first parent of ``commit`` (empty tree for a root commit) to ``to``."""
        if commit in self._shallow():
            return self._incomplete(
                None,
                to,
                GitWarning(
                    "shallow_boundary",
                    "History is truncated at this commit (shallow clone); its parent is not available, "
                    "so its changes cannot be shown.",
                ),
            )
        try:
            obj = self._obj(commit)
        except _CORRUPT:
            return self._incomplete(None, to, _warn_missing())
        if not isinstance(obj, Commit):
            raise BadRevision("Not a commit.")
        base = obj.parents[0].decode("ascii") if obj.parents else None
        return self._diff(base, to)

    def _incomplete(self, base: str | None, to: str, warning: GitWarning) -> ChangeSet:
        self._resolve_prefix()
        return ChangeSet(
            from_sha=base,
            to_sha=to,
            changes=(),
            complete=False,
            warnings=(*self._prefix_warnings, warning),
        )

    def _diff(self, base: str | None, to: str) -> ChangeSet:
        """Net tree difference of the scanned folder, ``base`` None = empty tree."""
        self._resolve_prefix()
        warnings: list[GitWarning] = list(self._prefix_warnings)
        try:
            old_tree = self._prefix_tree(base) if base is not None else None
            new_tree = self._prefix_tree(to)
            changes: list[FileChange] = []
            if old_tree != new_tree:
                # tree_changes walks both trees depth-first, each level in name order, i.e. in the order of
                # _path_key; so the first MAX_CHANGES + 1 changes are also the first ones after sorting.
                for ch in tree_changes(self._repo.object_store, old_tree, new_tree):
                    if len(changes) > MAX_CHANGES:
                        break
                    status = _STATUS.get(ch.type)
                    if status is None:  # unchanged / rename / copy cannot occur with renames off
                        continue
                    old = ch.old if ch.old is not None and ch.old.path is not None else None
                    new = ch.new if ch.new is not None and ch.new.path is not None else None
                    path = (new or old).path  # type: ignore[union-attr]
                    changes.append(
                        FileChange(
                            path=path.decode("utf-8", "surrogateescape"),
                            status=status,
                            old_sha=old.sha.decode("ascii") if old is not None and old.sha else None,
                            new_sha=new.sha.decode("ascii") if new is not None and new.sha else None,
                        )
                    )
        except BadRevision:
            raise
        except _CORRUPT:
            return self._incomplete(base, to, _warn_missing())
        changes.sort(key=_path_key)
        truncated = len(changes) > MAX_CHANGES
        if truncated:
            changes = changes[:MAX_CHANGES]
            warnings.append(
                GitWarning("too_many_changes", f"More than {MAX_CHANGES} files changed; the list is cut.")
            )
        return ChangeSet(
            from_sha=base,
            to_sha=to,
            changes=tuple(changes),
            complete=True,
            warnings=tuple(warnings),
            truncated=truncated,
        )


# --------------------------------------------------------------------------------------------- helpers


def _path_key(change: FileChange) -> tuple[bytes, ...]:
    """Sort key: path components as bytes (``a/x`` before ``a-b``), the order dulwich's tree walk yields."""
    return tuple(change.path.encode("utf-8", "surrogateescape").split(b"/"))


def _match_insensitive(tree: Tree, name: bytes) -> bytes | None:
    want = _fold(name)
    hits = [e.path for e in tree.iteritems() if _fold(e.path) == want]
    return hits[0] if len(hits) == 1 else None


def _fold(name: bytes) -> str:
    return unicodedata.normalize("NFC", name.decode("utf-8", "surrogateescape")).casefold()


def _epoch(value: datetime | None) -> float | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.timestamp()


def _record(sha: str, c: Commit) -> _Rec:
    m = _AUTHOR.match(c.author or b"")
    name, email = (m.group(1), m.group(2)) if m else (c.author or b"", b"")
    encoding = (c.encoding or b"utf-8").decode("ascii", "replace")
    message = (c.message or b"")[:_MAX_MESSAGE]
    try:
        text = message.decode(encoding, "replace")
    except LookupError:
        text = message.decode("utf-8", "replace")
    return _Rec(
        sha=sha,
        parents=tuple(p.decode("ascii") for p in c.parents),
        commit_time=int(c.commit_time),
        author_time=int(c.author_time),
        author_tz=int(c.author_timezone),
        author=name.decode("utf-8", "replace").strip(),
        email=email.decode("utf-8", "replace").strip(),
        message=_compact_message(text),
    )


def _compact_message(text: str) -> str:
    """Subject + first body line only (what the UI shows and searches), at most _MAX_KEPT_MESSAGE chars."""
    subject, body = _split_message(text)
    subject = subject[: _MAX_KEPT_MESSAGE - 2]
    return (subject + "\n\n" + body)[:_MAX_KEPT_MESSAGE] if body else subject


def _split_message(message: str) -> tuple[str, str]:
    lines = [ln.rstrip("\r") for ln in message.split("\n")]
    subject: list[str] = []
    i = 0
    while i < len(lines) and not lines[i].strip():
        i += 1
    while i < len(lines) and lines[i].strip():
        subject.append(lines[i].strip())
        i += 1
    body = next((ln.strip() for ln in lines[i:] if ln.strip()), "")
    return " ".join(subject), body


def _iso(epoch: int, tz_seconds: int) -> str:
    """ISO 8601 date; broken commits (absurd time or offset) fall back to UTC, then to an empty string."""
    try:
        tz = timezone(timedelta(seconds=tz_seconds))
    except (ValueError, OverflowError, TypeError):  # out-of-range offset in a broken commit
        tz = UTC
    for zone in (tz, UTC):
        try:
            return datetime.fromtimestamp(epoch, zone).isoformat()
        except (OSError, OverflowError, ValueError):
            continue
    return ""


def _as_int(value: object, name: str) -> int:
    if isinstance(value, bool):
        raise InvalidArgument(f"Invalid {name}.")
    try:
        return int(value)  # type: ignore[call-overload]
    except (TypeError, ValueError, OverflowError) as exc:
        raise InvalidArgument(f"Invalid {name}.") from exc


def _warn_missing() -> GitWarning:
    return GitWarning(
        "missing_objects",
        "Some objects needed for this comparison are not available locally (partial or shallow clone).",
    )


def _info(rec: _Rec, touches: bool | None, shallow: bool) -> CommitInfo:
    subject, body = _split_message(rec.message)
    return CommitInfo(
        sha=rec.sha,
        short=rec.sha[:7],
        subject=subject,
        body_first_line=body,
        author=rec.author,
        date=_iso(rec.author_time, rec.author_tz),
        parents=rec.parents,
        touches_folder=touches,
        shallow=shallow,
    )
