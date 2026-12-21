"""Git reader (app.gitview.repo) against dulwich-built fixture repositories; no git executable needed."""

import os
import stat
import sys
from datetime import UTC, datetime
from pathlib import Path

import pytest
from _gitrepo import Gitlink, RepoBuilder, snapshot
from dulwich.repo import Repo

from app.gitview import repo as gv
from app.gitview.repo import (
    EMPTY_TREE,
    BadRevision,
    GitViewError,
    InvalidArgument,
    NotARepository,
    open_repository,
    repo_status,
)

P = "is/Packages/"


@pytest.fixture(autouse=True)
def _clear_cache():
    gv._history_cache.clear()
    yield
    gv._history_cache.clear()


def _main_repo(root: Path) -> RepoBuilder:
    """c1 root, c2 modify, c3 outside-only, feature f1 (from c2), c4 delete, m1 merge(c4, f1), c5 change, c6 revert."""
    b = RepoBuilder(root)
    b.commit(
        "c1",
        {
            "README.md": b"hello\n",
            P + "PkgA/manifest.v3": b"<manifest/>",
            P + "PkgA/ns/a/flowOne/node.ndf": b"<node>flowOne</node>",
            P + "PkgA/ns/a/flowOne/flow.xml": b"<flow>1</flow>",
            P + "PkgA/ns/a/svcTwo/node.ndf": b"<node>svcTwo</node>",
            P + "PkgB/manifest.v3": b"<manifest/>",
            P + "PkgB/ns/b/svc/node.ndf": b"<node>svc</node>",
        },
        t=1000,
    )
    b.commit("c2", {P + "PkgA/ns/a/flowOne/flow.xml": b"<flow>2</flow>", "README.md": b"hi\n"}, t=1100)
    b.commit("c3", {"README.md": b"outside only\n"}, t=1250)
    b.commit(
        "f1", {P + "PkgB/ns/b/newSvc/node.ndf": b"<node>new</node>"}, t=1300, parents=["c2"], branch=None
    )
    b.commit("c4", {P + "PkgA/ns/a/flowOne/node.ndf": None, P + "PkgA/ns/a/flowOne/flow.xml": None}, t=1400)
    b.commit("m1", {P + "PkgB/ns/b/newSvc/node.ndf": b"<node>new</node>"}, t=1500, parents=["c4", "f1"])
    b.commit("c5", {P + "PkgA/ns/a/svcTwo/node.ndf": b"<node>svcTwo v2</node>"}, t=1600)
    b.commit("c6", {P + "PkgA/ns/a/svcTwo/node.ndf": b"<node>svcTwo</node>"}, t=1700, message=b"c6\n\nRevert c5\n")
    (root / "is" / "Packages").mkdir(parents=True)
    return b


@pytest.fixture
def built(tmp_path):
    b = _main_repo(tmp_path / "repo")
    b.close()
    return b


def _folder(b: RepoBuilder) -> Path:
    return b.path / "is" / "Packages"


# ------------------------------------------------------------------------------------------- status


def test_status_normal_repo(built):
    st = repo_status(_folder(built))
    assert st.is_repo and st.error is None
    assert st.prefix == "is/Packages"
    assert st.head == built.shas["c6"]
    assert st.branch == "main" and st.detached is False
    assert st.shallow is False and st.partial is False
    assert st.warnings == ()


def test_status_repo_root_and_subfolder(built):
    assert repo_status(built.path).prefix == ""
    sub = built.path / "is" / "Packages" / "PkgA"
    sub.mkdir()
    assert repo_status(sub).prefix == "is/Packages/PkgA"


def test_not_a_repository(tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    st = repo_status(plain)
    assert st.is_repo is False and st.error == "not_a_repo"
    with pytest.raises(NotARepository):
        open_repository(plain)
    assert repo_status(tmp_path / "missing").error == "not_a_repo"


def test_unborn_branch(tmp_path):
    b = RepoBuilder(tmp_path / "empty")
    b.close()
    st = repo_status(b.path)
    assert st.is_repo and st.head is None and st.branch == "main"
    assert [w.code for w in st.warnings] == ["no_commits"]
    with open_repository(b.path) as gr:
        page = gr.commits()
        assert page.items == () and page.total == 0
        with pytest.raises(BadRevision):
            gr.resolve("HEAD")


def test_detached_head(built):
    (Path(built.repo.controldir()) / "HEAD").write_text(built.shas["c4"] + "\n")
    st = repo_status(_folder(built))
    assert st.detached is True and st.branch is None and st.head == built.shas["c4"]
    with open_repository(_folder(built)) as gr:
        assert gr.commits().items[0].sha == built.shas["c4"]


def test_prefix_case_mismatch_is_resolved(tmp_path):
    b = RepoBuilder(tmp_path / "r")
    b.commit("c1", {P + "PkgA/manifest.v3": b"x"}, t=1)
    b.commit("c2", {P + "PkgA/manifest.v3": b"y"}, t=2)
    b.close()
    lower = tmp_path / "r" / "is" / "packages"  # tree spells it "Packages"
    lower.mkdir(parents=True)
    with open_repository(lower) as gr:
        assert gr.prefix == "is/Packages"
        cs = gr.changed_paths(None, b.shas["c2"])
        assert [c.path for c in cs.changes] == ["PkgA/manifest.v3"]
        assert gr.status().warnings == ()


def test_folder_not_in_head(built):
    untracked = built.path / "other"
    untracked.mkdir()
    with open_repository(untracked) as gr:
        assert [w.code for w in gr.status().warnings] == ["folder_not_in_head"]
        cs = gr.changed_paths(None, built.shas["c2"])
        assert cs.complete and cs.changes == ()
        assert [w.code for w in cs.warnings] == ["folder_not_in_head"]


# ------------------------------------------------------------------------------------------- commits


def test_commit_order_includes_merge_and_both_parents(built):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        page = gr.commits()
    assert [c.sha for c in page.items] == [s[x] for x in ["c6", "c5", "m1", "c4", "f1", "c3", "c2", "c1"]]
    assert page.total == 8 and page.has_more is False and page.truncated is False
    m1 = page.items[2]
    assert m1.parents == (s["c4"], s["f1"])
    touches = {c.subject: c.touches_folder for c in page.items}
    assert touches == {
        "c6": True,
        "c5": True,
        "m1": True,  # vs first parent c4 it brings newSvc
        "c4": True,
        "f1": True,
        "c3": False,  # README only
        "c2": True,
        "c1": True,  # root commit adds the folder
    }


def test_merge_to_first_parent_without_folder_change_does_not_touch(tmp_path):
    b = RepoBuilder(tmp_path / "r")
    b.commit("c1", {P + "A/x": b"1"}, t=1)
    b.commit("side", {"README": b"r"}, t=2, parents=["c1"], branch=None)
    b.commit("m", {"README": b"r"}, t=3, parents=["c1", "side"])
    b.close()
    (b.path / "is" / "Packages").mkdir(parents=True)
    with open_repository(b.path / "is" / "Packages") as gr:
        items = {c.subject: c for c in gr.commits().items}
        assert items["m"].touches_folder is False


def test_parent_never_listed_before_child_with_clock_skew(tmp_path):
    b = RepoBuilder(tmp_path / "r")
    b.commit("old-parent-new-date", {"a": b"1"}, t=5000)
    b.commit("child-older-date", {"a": b"2"}, t=1000)
    b.commit("side", {"b": b"1"}, t=3000, parents=["old-parent-new-date"], branch=None)
    b.commit("merge", {"b": b"1"}, t=2000, parents=["child-older-date", "side"])
    b.close()
    with open_repository(b.path) as gr:
        order = [c.subject for c in gr.commits().items]
    assert order.index("merge") < order.index("side") < order.index("old-parent-new-date")
    assert order.index("child-older-date") < order.index("old-parent-new-date")
    assert order[0] == "merge" and order[-1] == "old-parent-new-date"


def test_paging_offset_and_cursor(built):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        p1 = gr.commits(limit=3)
        assert [c.subject for c in p1.items] == ["c6", "c5", "m1"] and p1.has_more
        p2 = gr.commits(limit=3, offset=3)
        assert [c.subject for c in p2.items] == ["c4", "f1", "c3"]
        p3 = gr.commits(limit=3, after=s["c3"])
        assert [c.subject for c in p3.items] == ["c2", "c1"] and p3.has_more is False
        with pytest.raises(BadRevision):
            gr.commits(after="0" * 40)


def test_filters(built):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        assert [c.subject for c in gr.commits(text="REVERT").items] == ["c6"]
        assert [c.sha for c in gr.commits(text=s["c2"][:8]).items] == [s["c2"]]
        assert gr.commits(author="alice@EXAMPLE").total == 8
        assert gr.commits(author="bob").total == 0
        since = datetime.fromtimestamp(1400, UTC)
        until = datetime.fromtimestamp(1600, UTC).replace(tzinfo=None)  # naive = UTC
        assert [c.subject for c in gr.commits(since=since, until=until).items] == ["c5", "m1", "c4"]


def test_commit_metadata(tmp_path):
    b = RepoBuilder(tmp_path / "r")
    b.commit(
        "c1",
        {"a": b"1"},
        t=1_700_000_000,
        tz=7200,
        author=b"Jo\xc5\xbee Novak <jn@example.com>",
        message=b"Subject line\ncontinued\n\n\nFirst body line\nsecond\n",
    )
    b.close()
    with open_repository(b.path) as gr:
        (c,) = gr.commits().items
    assert c.subject == "Subject line continued"
    assert c.body_first_line == "First body line"
    assert c.author == "Jože Novak"
    assert c.date == "2023-11-15T00:13:20+02:00"
    assert c.short == c.sha[:7] and c.parents == () and c.shallow is False


def test_resolve(built):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        assert gr.resolve("HEAD") == s["c6"]
        assert gr.resolve(s["c2"].upper()) == s["c2"]
        assert gr.resolve(s["c2"][:10]) == s["c2"]
        tree = built.repo.object_store[s["c2"].encode()].tree.decode()
        for bad in ["", "zz", "HEAD~1", "../x", "0" * 40, tree, s["c2"][:3]]:
            with pytest.raises(BadRevision):
                gr.resolve(bad)


# ------------------------------------------------------------------------------------------- diffs


def _paths(cs):
    return [(c.path, c.status) for c in cs.changes]


def test_single_commit_vs_first_parent_restricted_to_folder(built):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        cs = gr.changed_paths(None, s["c2"])
        assert cs.complete and cs.from_sha == s["c1"] and cs.to_sha == s["c2"]
        assert _paths(cs) == [("PkgA/ns/a/flowOne/flow.xml", "modified")]
        ch = cs.changes[0]
        assert ch.old_sha and ch.new_sha and ch.old_sha != ch.new_sha
        assert gr.changed_paths(None, s["c3"]).changes == ()


def test_root_commit_vs_empty_tree(built):
    with open_repository(_folder(built)) as gr:
        cs = gr.changed_paths(None, built.shas["c1"])
    assert cs.complete and cs.from_sha is None
    assert {p for p, st in _paths(cs) if st == "added"} == {
        "PkgA/manifest.v3",
        "PkgA/ns/a/flowOne/node.ndf",
        "PkgA/ns/a/flowOne/flow.xml",
        "PkgA/ns/a/svcTwo/node.ndf",
        "PkgB/manifest.v3",
        "PkgB/ns/b/svc/node.ndf",
    }
    assert all(c.old_sha is None and c.new_sha for c in cs.changes)


def test_delete_and_merge(built):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        cs = gr.changed_paths(None, s["c4"])
        assert _paths(cs) == [
            ("PkgA/ns/a/flowOne/flow.xml", "deleted"),
            ("PkgA/ns/a/flowOne/node.ndf", "deleted"),
        ]
        assert all(c.new_sha is None and c.old_sha for c in cs.changes)
        merge = gr.changed_paths(None, s["m1"])
        assert merge.from_sha == s["c4"]
        assert _paths(merge) == [("PkgB/ns/b/newSvc/node.ndf", "added")]


def test_range_is_net_difference(built):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        assert gr.changed_paths(s["c4"], s["c6"]).changes != ()  # m1 adds newSvc
        assert _paths(gr.changed_paths(s["m1"], s["c6"])) == []  # c5 reverted by c6
        net = gr.changed_paths(s["c1"], s["c6"])
        assert _paths(net) == [
            ("PkgA/ns/a/flowOne/flow.xml", "deleted"),
            ("PkgA/ns/a/flowOne/node.ndf", "deleted"),
            ("PkgB/ns/b/newSvc/node.ndf", "added"),
        ]
        back = gr.changed_paths(s["c6"], s["c1"])
        assert {p: st for p, st in _paths(back)}["PkgB/ns/b/newSvc/node.ndf"] == "deleted"
        assert gr.changed_paths(s["c2"], s["c2"]).changes == ()
        with pytest.raises(BadRevision):
            gr.changed_paths("nope", s["c2"])


def test_folder_added_later_and_gitlink(tmp_path):
    b = RepoBuilder(tmp_path / "r")
    b.commit("c1", {"README": b"1"}, t=1)
    b.commit("c2", {P + "A/x": b"1", P + "sub": Gitlink("ab" * 20)}, t=2)
    b.commit("c3", {P + "sub": Gitlink("cd" * 20)}, t=3)
    b.close()
    (b.path / "is" / "Packages").mkdir(parents=True)
    with open_repository(b.path / "is" / "Packages") as gr:
        assert _paths(gr.changed_paths(None, b.shas["c2"])) == [("A/x", "added"), ("sub", "added")]
        cs = gr.changed_paths(None, b.shas["c3"])
        assert _paths(cs) == [("sub", "modified")]
        assert cs.changes[0].new_sha == "cd" * 20
        items = {c.subject: c.touches_folder for c in gr.commits().items}
        assert items == {"c3": True, "c2": True, "c1": False}


# ------------------------------------------------------------------------------------------- odd repositories


def test_shallow_clone_boundary(tmp_path):
    b = _main_repo(tmp_path / "repo")
    s = b.shas
    b.loose_object_path(s["c1"]).unlink()  # parent of the boundary is absent, as in a real shallow clone
    b.close()
    (tmp_path / "repo" / ".git" / "shallow").write_text(s["c2"] + "\n")
    folder = tmp_path / "repo" / "is" / "Packages"
    st = repo_status(folder)
    assert st.shallow is True and "shallow" in [w.code for w in st.warnings]
    with open_repository(folder) as gr:
        page = gr.commits()
        assert page.items[-1].sha == s["c2"] and page.items[-1].shallow is True
        assert page.items[-1].touches_folder is None
        assert page.truncated is False and "shallow" in [w.code for w in page.warnings]
        cs = gr.changed_paths(None, s["c2"])
        assert cs.complete is False and cs.changes == ()
        assert [w.code for w in cs.warnings] == ["shallow_boundary"]
        assert _paths(gr.changed_paths(None, s["c4"]))  # normal commits still work


def test_missing_parent_object_without_shallow_marker(tmp_path):
    b = _main_repo(tmp_path / "repo")
    b.loose_object_path(b.shas["c1"]).unlink()
    b.close()
    with open_repository(tmp_path / "repo" / "is" / "Packages") as gr:
        page = gr.commits()
        assert page.truncated is True and "missing_objects" in [w.code for w in page.warnings]
        assert page.items[-1].sha == b.shas["c2"] and page.items[-1].touches_folder is None
        cs = gr.changed_paths(None, b.shas["c2"])
        assert cs.complete is False and [w.code for w in cs.warnings] == ["missing_objects"]


def test_missing_tree_object(tmp_path):
    b = _main_repo(tmp_path / "repo")
    tree = b.repo.object_store[b.shas["c2"].encode()].tree.decode()
    b.loose_object_path(tree).unlink()
    b.close()
    with open_repository(tmp_path / "repo" / "is" / "Packages") as gr:
        cs = gr.changed_paths(None, b.shas["c2"])
        assert cs.complete is False and [w.code for w in cs.warnings] == ["missing_objects"]


def test_walk_cap_marks_truncated(built, monkeypatch):
    monkeypatch.setattr(gv, "MAX_WALK", 3)
    with open_repository(_folder(built)) as gr:
        page = gr.commits()
    assert [c.subject for c in page.items] == ["c6", "c5", "m1"]
    assert page.truncated is True and "history_truncated" in [w.code for w in page.warnings]


def test_partial_clone_promisor_remote(built):
    cfg = Path(built.repo.controldir()) / "config"
    cfg.write_text(
        cfg.read_text() + '[remote "origin"]\n\turl = file:///x\n\tpromisor = true\n\tpartialclonefilter = blob:none\n'
    )
    st = repo_status(_folder(built))
    assert st.is_repo and st.partial is True and "partial" in [w.code for w in st.warnings]


def test_partial_clone_marker_file(built):
    pack_dir = Path(built.repo.commondir()) / "objects" / "pack"
    pack_dir.mkdir(parents=True, exist_ok=True)
    (pack_dir / "pack-123.promisor").write_text("")
    assert repo_status(_folder(built)).partial is True


def _add_extension(b: RepoBuilder, line: str) -> None:
    cfg = Path(b.repo.controldir()) / "config"
    text = cfg.read_text().replace("repositoryformatversion = 0", "repositoryformatversion = 1")
    cfg.write_text(text + f"[extensions]\n\t{line}\n")


def test_partialclone_extension_is_tolerated(built):
    # Older git writes extensions.partialClone; dulwich alone refuses to open such a repo.
    _add_extension(built, "partialClone = origin")
    before = (Path(built.repo.controldir()) / "config").read_bytes()
    st = repo_status(_folder(built))
    assert st.is_repo and st.partial is True and st.head == built.shas["c6"]
    with open_repository(_folder(built)) as gr:
        assert _paths(gr.changed_paths(None, built.shas["c2"])) == [("PkgA/ns/a/flowOne/flow.xml", "modified")]
    assert (Path(built.repo.controldir()) / "config").read_bytes() == before


def test_unknown_extension_is_reported_not_raised(built):
    _add_extension(built, "somethingNew = true")
    st = repo_status(_folder(built))
    assert st.is_repo is False and st.error == "unsupported_repo"


def test_gitfile_submodule_layout(tmp_path):
    outer = RepoBuilder(tmp_path / "outer")
    outer.commit("o1", {"README": b"outer"}, t=1)
    outer.close()
    sub_dir = tmp_path / "outer" / "sub"
    inner = _main_repo(sub_dir)
    inner.close()
    modules = tmp_path / "outer" / ".git" / "modules" / "sub"
    modules.parent.mkdir(parents=True)
    (sub_dir / ".git").rename(modules)
    (sub_dir / ".git").write_text("gitdir: ../.git/modules/sub\n")
    with (modules / "config").open("a") as f:
        f.write("[core]\n\tworktree = ../../../sub\n")
    st = repo_status(sub_dir / "is" / "Packages")
    assert st.is_repo and st.prefix == "is/Packages" and st.head == inner.shas["c6"]
    with open_repository(sub_dir / "is" / "Packages") as gr:
        assert _paths(gr.changed_paths(None, inner.shas["c2"])) == [("PkgA/ns/a/flowOne/flow.xml", "modified")]


def test_linked_worktree_and_shared_shallow_file(tmp_path):
    b = _main_repo(tmp_path / "repo")
    s = b.shas
    b.repo.refs[b"refs/heads/wt"] = s["c4"].encode()
    wt = b.repo.worktrees.add(str(tmp_path / "wt"), branch=b"wt")
    wt.close()
    b.close()
    folder = tmp_path / "wt" / "is" / "Packages"
    folder.mkdir(parents=True, exist_ok=True)
    st = repo_status(folder)
    assert st.is_repo and st.branch == "wt" and st.head == s["c4"] and st.prefix == "is/Packages"
    (tmp_path / "repo" / ".git" / "shallow").write_text(s["c2"] + "\n")  # lives in the common dir
    assert repo_status(folder).shallow is True
    with open_repository(folder) as gr:
        assert [c.subject for c in gr.commits().items] == ["c4", "c3", "c2"]


def test_bare_repository_is_not_usable(tmp_path):
    bare = tmp_path / "bare.git"
    bare.mkdir()
    Repo.init_bare(str(bare)).close()
    (bare / "objects" / "x").mkdir()
    assert repo_status(bare / "objects" / "x").error == "not_a_repo"


# ------------------------------------------------------------------------------------------- read-only


def _exercise(folder: Path) -> None:
    """Call every public function; results do not matter, only that nothing is written."""
    repo_status(folder)
    with open_repository(folder) as gr:
        gr.status()
        page = gr.commits(text="c", author="alice")
        if page.items:
            gr.commits(limit=2, after=page.items[0].sha)
        all_shas = [c.sha for c in gr.commits().items]
        gr.resolve(all_shas[-1][:8])
        for x in all_shas:
            gr.changed_paths(None, x)
            gr.changed_range(x, all_shas[0])
        gr.changed_paths(EMPTY_TREE, all_shas[0])
        gr.changed_paths(all_shas[-1], all_shas[0])


def _packed_repo(tmp_path: Path) -> tuple[Path, dict[str, str]]:
    b = _main_repo(tmp_path / "repo")
    b.pack()  # read through pack + idx, the realistic layout
    b.close()
    root = tmp_path / "repo"
    (root / "is" / "Packages" / "PkgA").mkdir()
    return root, b.shas


def test_reader_writes_nothing(tmp_path):
    root, s = _packed_repo(tmp_path)
    before = snapshot(root)
    for folder in (root, root / "is" / "Packages", root / "is" / "Packages" / "PkgA"):
        _exercise(folder)
    assert snapshot(root) == before


def test_reader_writes_nothing_shallow(tmp_path):
    root, s = _packed_repo(tmp_path)
    (root / ".git" / "shallow").write_text(s["c2"] + "\n")
    before = snapshot(root)
    _exercise(root / "is" / "Packages")
    assert snapshot(root) == before


def test_reader_writes_nothing_linked_worktree(tmp_path):
    root, s = _packed_repo(tmp_path)
    r = Repo(str(root))
    r.refs[b"refs/heads/wt"] = s["c4"].encode()
    r.worktrees.add(str(tmp_path / "wt"), branch=b"wt").close()
    r.close()
    folder = tmp_path / "wt" / "is" / "Packages"
    folder.mkdir(parents=True, exist_ok=True)
    before = (snapshot(root), snapshot(tmp_path / "wt"))
    _exercise(folder)
    assert (snapshot(root), snapshot(tmp_path / "wt")) == before


def _chmod_tree(root: Path, writable: bool) -> None:
    for dirpath, dirnames, filenames in os.walk(root):
        for name in [*dirnames, *filenames, ""]:
            p = os.path.join(dirpath, name) if name else dirpath
            mode = os.stat(p).st_mode
            os.chmod(p, mode | stat.S_IWUSR if writable else mode & ~(stat.S_IWUSR | stat.S_IWGRP | stat.S_IWOTH))


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX permissions")
@pytest.mark.skipif(hasattr(os, "geteuid") and os.geteuid() == 0, reason="root ignores write permissions")
def test_reader_works_on_read_only_repository(tmp_path):
    root, s = _packed_repo(tmp_path)
    (root / ".git" / "shallow").write_text(s["c2"] + "\n")
    _chmod_tree(root, writable=False)
    try:
        before = snapshot(root)
        for folder in (root, root / "is" / "Packages"):
            _exercise(folder)
        with open_repository(root / "is" / "Packages") as gr:
            assert gr.status().head == s["c6"]
            assert [c.path for c in gr.changed_range(s["c4"], s["c6"]).changes]
        assert snapshot(root) == before
    finally:
        _chmod_tree(root, writable=True)


# ------------------------------------------------------------------------------------------- ranges, limits, robustness


def test_changed_range_includes_both_end_commits(built):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        # c2 (modify flow.xml) .. c4 (delete flowOne): base = c1, so c2's own change is inside the range
        rng = gr.changed_range(s["c2"], s["c4"])
        assert rng.complete and rng.from_sha == s["c1"] and rng.to_sha == s["c4"]
        assert _paths(rng) == [
            ("PkgA/ns/a/flowOne/flow.xml", "deleted"),
            ("PkgA/ns/a/flowOne/node.ndf", "deleted"),
        ]
        assert _paths(gr.changed_range(s["c5"], s["c5"])) == _paths(gr.changed_paths(None, s["c5"]))
        assert _paths(gr.changed_range(s["c5"], s["c6"])) == []  # change + revert


def test_changed_range_from_root_uses_empty_tree(built):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        rng = gr.changed_range(s["c1"], s["c2"])
        assert rng.complete and rng.from_sha is None
        assert _paths(rng) == _paths(gr.changed_paths(EMPTY_TREE, s["c2"]))
        assert ("PkgA/ns/a/flowOne/flow.xml", "added") in _paths(rng)
        assert all(st == "added" for _, st in _paths(rng))


def test_changed_range_from_shallow_boundary_is_incomplete(tmp_path):
    b = _main_repo(tmp_path / "repo")
    s = b.shas
    b.loose_object_path(s["c1"]).unlink()
    b.close()
    (tmp_path / "repo" / ".git" / "shallow").write_text(s["c2"] + "\n")
    with open_repository(tmp_path / "repo" / "is" / "Packages") as gr:
        rng = gr.changed_range(s["c2"], s["c6"])
        assert rng.complete is False and rng.changes == () and rng.to_sha == s["c6"]
        assert [w.code for w in rng.warnings] == ["shallow_boundary"]
        assert gr.changed_range(s["c4"], s["c6"]).complete is True
        # the explicit empty base still works at the boundary
        assert gr.changed_paths(EMPTY_TREE, s["c2"]).complete is True


def test_empty_tree_sentinel(built):
    with open_repository(_folder(built)) as gr:
        cs = gr.changed_paths(EMPTY_TREE, built.shas["c6"])
    assert cs.complete and cs.from_sha is None
    assert {st for _, st in _paths(cs)} == {"added"} and len(cs.changes) == 5


def test_bad_paging_arguments(built):
    with open_repository(_folder(built)) as gr:
        for kwargs in ({"limit": "x"}, {"offset": None}, {"limit": True}, {"offset": 1e400}):
            with pytest.raises(InvalidArgument):
                gr.commits(**kwargs)
        with pytest.raises(BadRevision):
            gr.commits(after=123)  # type: ignore[arg-type]
        assert len(gr.commits(limit="2").items) == 2


def test_changed_paths_cap(built, monkeypatch):
    monkeypatch.setattr(gv, "MAX_CHANGES", 2)
    with open_repository(_folder(built)) as gr:
        cs = gr.changed_paths(None, built.shas["c1"])
        assert cs.truncated is True and cs.complete is True and len(cs.changes) == 2
        assert [c.path for c in cs.changes] == ["PkgA/manifest.v3", "PkgA/ns/a/flowOne/flow.xml"]
        assert "too_many_changes" in [w.code for w in cs.warnings]
        assert gr.changed_paths(None, built.shas["c2"]).truncated is False


def test_missing_objects_never_escape_as_internal_errors(tmp_path):
    b = _main_repo(tmp_path / "repo")
    s = b.shas
    head_tree = b.repo.object_store[s["c6"].encode()].tree.decode()
    b.loose_object_path(head_tree).unlink()
    b.loose_object_path(s["c3"]).unlink()
    b.close()
    folder = tmp_path / "repo" / "is" / "Packages"
    st = repo_status(folder)
    assert st.is_repo and st.head == s["c6"]
    with open_repository(folder) as gr:
        page = gr.commits()
        assert page.truncated is True and page.items[0].touches_folder is None
        for call in (
            lambda: gr.changed_paths(None, s["c6"]),
            lambda: gr.changed_range(s["c2"], s["c6"]),
            lambda: gr.changed_paths(EMPTY_TREE, s["c6"]),
        ):
            cs = call()
            assert cs.complete is False and "missing_objects" in [w.code for w in cs.warnings]
        with pytest.raises(GitViewError):
            gr.changed_range(s["c3"], s["c6"])  # unknown (missing) commit -> bad_revision


def test_iso_date_fallbacks():
    assert gv._iso(0, 3600) == "1970-01-01T01:00:00+01:00"
    assert gv._iso(0, 10**9) == "1970-01-01T00:00:00+00:00"  # absurd offset -> UTC
    assert gv._iso(10**20, 0) == ""  # absurd time -> no date instead of a crash


# ------------------------------------------------------------------------------------------- final review fixes


def test_malformed_config_is_unsupported_with_fixed_message(built):
    cfg = Path(built.repo.controldir()) / "config"
    cfg.write_text(cfg.read_text() + "[core\n secret-value /very/private/path\n")
    st = repo_status(_folder(built))
    assert st.is_repo is False and st.error == "unsupported_repo"
    msg = st.warnings[0].message
    assert "private" not in msg and "secret" not in msg and "damaged" in msg
    with pytest.raises(gv.UnsupportedRepository):
        open_repository(_folder(built))


def test_non_utf8_config_is_unsupported(built):
    cfg = Path(built.repo.controldir()) / "config"
    cfg.write_bytes(cfg.read_bytes() + b'[remote "\xff\xfe"]\n\turl = x\n')
    st = repo_status(_folder(built))
    assert st.error in (None, "unsupported_repo")  # dulwich may accept it; it must never raise


def test_unsupported_extension_message_has_only_the_name(built):
    _add_extension(built, "refStorage = /secret/place")
    st = repo_status(_folder(built))
    assert st.error == "unsupported_repo"
    assert "refStorage" in st.warnings[0].message and "secret" not in st.warnings[0].message


def test_dangling_gitfile_is_not_a_repo(tmp_path):
    d = tmp_path / "wt"
    d.mkdir()
    (d / ".git").write_text("gitdir: /nonexistent/secret/path\n")
    st = repo_status(d)
    assert st.is_repo is False and st.error == "not_a_repo" and "secret" not in st.warnings[0].message
    (d / ".git").write_text("badgitdir: nowhere\n")
    assert repo_status(d).error in ("not_a_repo", "unsupported_repo")


@pytest.mark.parametrize("content", [None, "", "garbage\n", "ref: refs/heads/../../x\n"])
def test_unreadable_head_is_not_reported_as_detached(built, content):
    head = Path(built.repo.controldir()) / "HEAD"
    if content is None:
        head.unlink()
    else:
        head.write_text(content)
    st = repo_status(_folder(built))
    if st.is_repo:
        assert st.detached is False and st.head is None
        codes = [w.code for w in st.warnings]
        assert "head_unreadable" in codes or "no_commits" in codes
        with open_repository(_folder(built)) as gr:
            assert gr.commits().items == ()
    else:
        assert st.error in ("not_a_repo", "unsupported_repo")


def test_truncated_history_explains_unknown_commits(built, monkeypatch):
    monkeypatch.setattr(gv, "MAX_WALK", 3)
    s = built.shas
    with open_repository(_folder(built)) as gr:
        with pytest.raises(BadRevision, match="truncated"):
            gr.resolve(s["c1"][:10])
        with pytest.raises(BadRevision, match="truncated"):
            gr.order_range(s["c1"], s["c6"])
        assert gr.order_range(s["c5"], s["c6"])[:2] == (s["c5"], s["c6"])
    monkeypatch.setattr(gv, "MAX_WALK", 50_000)
    with open_repository(_folder(built)) as gr, pytest.raises(BadRevision) as exc:
        gr.resolve("0000000")
    assert "truncated" not in str(exc.value)


def test_early_stop_keeps_the_same_first_changes(tmp_path, monkeypatch):
    b = RepoBuilder(tmp_path / "r")
    b.commit("c1", {"t": b"file", "keep": b"k", "m/x": b"1"}, t=1)
    names = ["a.b", "a-b", "a/x", "a/y/z", "a0", "ab", "A", "Z/q", "bé", "b~", "m/x", "m.x", "t/x"]
    b.commit("c2", {**{n: n.encode() for n in names if n != "m/x"}, "m/x": b"2", "t": None}, t=2)
    b.close()
    with open_repository(b.path) as gr:
        full = gr.changed_paths(None, b.shas["c2"]).changes
    assert len(full) >= 14
    assert [c.path for c in full] == sorted((c.path for c in full), key=lambda p: p.encode().split(b"/"))
    for k in range(1, len(full) + 1):
        monkeypatch.setattr(gv, "MAX_CHANGES", k)
        with open_repository(b.path) as gr:
            cs = gr.changed_paths(None, b.shas["c2"])
        assert cs.changes == full[:k], k
        assert cs.truncated is (k < len(full))


def test_history_cache_keeps_only_subject_and_first_body_line(tmp_path):
    b = RepoBuilder(tmp_path / "r")
    b.commit("c1", {"a": b"1"}, t=1, message=b"Subj\n\nfirst body\nthird line TSK-9\n" + b"x" * 5000)
    b.commit("c2", {"a": b"2"}, t=2, message=b"S" * 3000 + b"\n")
    b.close()
    with open_repository(b.path) as gr:
        items = {c.sha: c for c in gr.commits().items}
        assert gr.commits(text="first body").total == 1
        assert gr.commits(text="TSK-9").total == 0  # only the subject and first body line are searched
    c1, c2 = items[b.shas["c1"]], items[b.shas["c2"]]
    assert (c1.subject, c1.body_first_line) == ("Subj", "first body")
    assert len(c2.subject) <= gv._MAX_KEPT_MESSAGE
    (recs, _, _), = gv._history_cache.values()
    assert all(len(r.message) <= gv._MAX_KEPT_MESSAGE for r in recs)


def test_concurrent_first_requests_walk_once(built, monkeypatch):
    import threading

    calls = []
    orig = gv.GitRepository._walk

    def slow_walk(self, head, shallow):
        calls.append(head)
        import time

        time.sleep(0.05)
        return orig(self, head, shallow)

    monkeypatch.setattr(gv.GitRepository, "_walk", slow_walk)
    results = []

    def worker():
        with open_repository(_folder(built)) as gr:
            results.append(gr.commits().total)

    threads = [threading.Thread(target=worker) for _ in range(5)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert results == [8] * 5 and len(calls) == 1 and gv._walk_locks == {}


def test_tree_lookups_are_memoised_per_instance(built, monkeypatch):
    s = built.shas
    with open_repository(_folder(built)) as gr:
        assert gr.has_file(s["c2"], "PkgA/ns/a/flowOne/node.ndf") is True
        assert gr.has_file(s["c2"], "PkgA/ns/a/flowOne") is False
        reads = []
        orig = gr._obj
        monkeypatch.setattr(gr, "_obj", lambda sha: reads.append(sha) or orig(sha))
        assert gr.has_file(s["c2"], "PkgA/ns/a/flowOne/node.ndf") is True
        assert reads == []  # answered from the memo
        assert gr.has_file(s["c2"], "PkgA/ns/a/svcTwo/node.ndf") is True
        assert len(reads) == 1  # only the svcTwo tree is new; folder, PkgA, ns and a trees are memoised
        reads.clear()
        gr.changed_paths(None, s["c2"])
        assert s["c2"].encode() not in reads  # commit -> folder tree is memoised too
