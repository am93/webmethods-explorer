"""Build git repositories with dulwich at object level (no git executable needed, deterministic times)."""

from __future__ import annotations

import os
from pathlib import Path

from dulwich.objects import Blob, Commit, Tree
from dulwich.repo import Repo


class Gitlink:
    """File value for a submodule entry (mode 160000); the commit object is not stored."""

    def __init__(self, sha: str) -> None:
        self.sha = sha.encode("ascii")


class RepoBuilder:
    """A non-bare repo at ``path`` whose commits are written straight into the object store.

    ``commit`` takes a mapping path -> bytes | Gitlink | None (None deletes) applied on top of the first
    parent's file state. The working tree is not touched except for directories the test creates.
    """

    def __init__(self, path: Path, branch: bytes = b"main") -> None:
        path.mkdir(parents=True, exist_ok=True)
        self.path = path
        self.repo = Repo.init(str(path))
        self.repo.refs.set_symbolic_ref(b"HEAD", b"refs/heads/" + branch)
        self.state: dict[str, dict[str, object]] = {}  # sha -> files
        self.shas: dict[str, str] = {}  # label -> sha

    def close(self) -> None:
        self.repo.close()

    def _tree(self, files: dict[str, object]) -> bytes:
        root: dict = {}
        for p, data in files.items():
            node = root
            *dirs, name = p.split("/")
            for d in dirs:
                node = node.setdefault(d, {})
            node[name] = data
        return self._mk(root)

    def _mk(self, node: dict) -> bytes:
        t = Tree()
        for name, v in node.items():
            if isinstance(v, dict):
                t.add(name.encode(), 0o040000, self._mk(v))
            elif isinstance(v, Gitlink):
                t.add(name.encode(), 0o160000, v.sha)
            else:
                b = Blob.from_string(v)
                self.repo.object_store.add_object(b)
                t.add(name.encode(), 0o100644, b.id)
        self.repo.object_store.add_object(t)
        return t.id

    def commit(
        self,
        label: str,
        changes: dict[str, object],
        *,
        t: int,
        parents: list[str] | None = None,
        message: bytes | None = None,
        author: bytes = b"Alice Example <alice@example.com>",
        tz: int = 0,
        branch: bytes | None = b"main",
    ) -> str:
        """Create a commit; ``parents`` are labels (default: current branch tip). Returns the sha."""
        if parents is None:
            tip = self.repo.refs.read_ref(b"refs/heads/" + branch) if branch else None
            parent_shas = [tip.decode()] if tip else []
        else:
            parent_shas = [self.shas[p] for p in parents]
        files = dict(self.state[parent_shas[0]]) if parent_shas else {}
        for p, data in changes.items():
            if data is None:
                files.pop(p, None)
            else:
                files[p] = data
        c = Commit()
        c.tree = self._tree(files)
        c.parents = [s.encode() for s in parent_shas]
        c.author = c.committer = author
        c.author_time = c.commit_time = t
        c.author_timezone = c.commit_timezone = tz
        c.message = message if message is not None else label.encode() + b"\n"
        self.repo.object_store.add_object(c)
        sha = c.id.decode()
        self.state[sha] = files
        self.shas[label] = sha
        if branch:
            self.repo.refs[b"refs/heads/" + branch] = c.id
        return sha

    def loose_object_path(self, sha: str) -> Path:
        return Path(self.repo.commondir()) / "objects" / sha[:2] / sha[2:]

    def pack(self) -> None:
        self.repo.object_store.pack_loose_objects()


def snapshot(root: Path) -> dict[str, tuple]:
    """Every file and directory under ``root`` with size and mtime (for "nothing was written" checks)."""
    out: dict[str, tuple] = {}
    for dirpath, dirnames, filenames in os.walk(root):
        for d in dirnames:
            p = os.path.join(dirpath, d)
            out[os.path.relpath(p, root)] = ("dir", os.stat(p).st_mtime_ns)
        for f in filenames:
            p = os.path.join(dirpath, f)
            st = os.stat(p)
            out[os.path.relpath(p, root)] = ("file", st.st_size, st.st_mtime_ns)
    return out
