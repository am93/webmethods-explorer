"""Map changed paths of the scanned folder (from :mod:`app.gitview.repo`) to IS packages and entities.

Naming follows the folder scanner (:mod:`app.scanner.folder_source`, :mod:`app.scanner.code_analysis`):

* Package = first path part below the scanned folder (the ``Packages`` folder); in single-package mode
  (the scanned folder itself holds ``manifest.v3``) every path belongs to that one package.
* ``<pkg>/ns/<a>/<b>/<name>/<file>`` -> entity ``a.b:name`` (the file's directory is the asset directory,
  so the deepest directory wins for nested assets). ``node.idf`` (folder node) and ``ns/<file>`` are
  package-level. Whether the directory really is an asset is decided in :func:`resolve`: its ``node.ndf``
  is in the change set, or the last scan knows that qualified name; otherwise the nearest ancestor asset
  directory takes the file, or it becomes a package-level change.
* ``*.java`` anywhere in a package except below ``ns``, ``.git`` and ``node_modules`` -> the Java services of
  its class (``code/source/a/b/Util.java`` -> folder ``a.b.Util``; owners chosen like the code analysis).
* ``*.bak`` is ignored, as the scanner does. Anything else in a package is a package-level change.
* Case: ``node.ndf`` / ``node.idf`` / ``manifest.v3`` are matched exactly (the scanner looks them up exactly);
  ``ns``, ``.bak`` and ``.java`` case-insensitively. Package and qualified names are matched against the
  scan exactly first, then case-insensitively when that is unique. ``\\`` is accepted as a separator.

Entity state comes from git only (``added`` / ``deleted`` = its ``node.ndf`` was added / deleted, otherwise
``modified``; ``renamed`` = a deleted ``node.ndf`` blob re-appears byte-identical as exactly one added
``node.ndf`` and no other deleted one has that blob - anything ambiguous stays delete + add). Whether the
entity exists in the last scan is separate (``in_scan`` / ``removed_in_scan``): a deleted entity may still be
in an older scan, a modified one may never have been scanned (a ghost).

:func:`map_changes` and :func:`resolve` are pure; :func:`load_scan_index` reads the database.
"""

from __future__ import annotations

import os
from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field, replace
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.models import Asset, Package
from app.gitview.repo import ChangeSet, FileChange, GitWarning
from app.scanner.code_analysis import CodeAsset, class_owners, java_class_key
from app.scanner.folder_source import FOLDER_FILE, MANIFEST, NODE_FILE, asset_qualified_name

CHUNK = 500  # names per IN (...)

ADDED, MODIFIED, DELETED, RENAMED = "added", "modified", "deleted", "renamed"
_SKIP_JAVA_DIRS = frozenset({".git", "node_modules"})  # as code_analysis._java_files


# ------------------------------------------------------------------------------------------------ results


@dataclass(frozen=True)
class EntityChange:
    package: str
    qualified_name: str
    state: str  # added | modified | deleted | renamed (git only)
    paths: tuple[str, ...]  # changed paths attributed to the entity (relative to the scanned folder)
    ns_parts: tuple[str, ...] = ()  # asset directory below ns; () for an entity found through Java only
    confirmed: bool = False  # its node.ndf is in the change set (an asset in one of the two trees)
    renamed_from: tuple[str, str] | None = None  # (package, qualified name) of the old asset
    from_java: bool = False  # (also) a changed Java source of its class
    # filled by resolve():
    asset_ids: tuple[str, ...] = ()  # rows of the last scan (one per asset type), alive ones only if any
    asset_type: str | None = None
    in_scan: bool = False  # an alive (not removed) asset of the last scan
    removed_in_scan: bool = False  # known to the scan only as removed


@dataclass(frozen=True)
class PackageChange:
    name: str
    state: str  # added | modified | deleted (manifest.v3 added / deleted, else modified)
    paths: tuple[str, ...]  # package-level changed paths (not attributed to an entity)
    entity_count: int = 0
    renamed_away: tuple[str, ...] = ()  # qualified names moved to another package (exact rename)
    # filled by resolve():
    in_scan: bool = False
    removed_in_scan: bool = False


@dataclass(frozen=True)
class JavaChange:
    package: str
    class_key: str  # java_class_key of the source file, = namespace_path of its services
    paths: tuple[str, ...]


@dataclass(frozen=True)
class MappedChanges:
    packages: tuple[PackageChange, ...]
    entities: tuple[EntityChange, ...]
    java: tuple[JavaChange, ...] = ()  # unresolved Java sources (resolve() attributes them and empties this)
    ignored: tuple[str, ...] = ()  # *.bak
    outside: tuple[str, ...] = ()  # not inside any package
    complete: bool = True
    truncated: bool = False
    warnings: tuple[GitWarning, ...] = ()


# ------------------------------------------------------------------------------------------------ paths


def single_package_name(folder: str | os.PathLike[str]) -> str | None:
    """The package name when the scanned folder itself is a package (as the scanner decides), else None."""
    p = Path(folder)
    return p.name if (p / MANIFEST).is_file() else None


def split_path(path: str) -> tuple[str, ...]:
    """POSIX parts of a path relative to the scanned folder (``\\`` separates too; ``.``/empty dropped)."""
    return tuple(p for p in path.replace("\\", "/").split("/") if p not in ("", "."))


@dataclass(frozen=True)
class PathTarget:
    kind: str  # entity | java | package | ignored | outside
    package: str | None = None
    key: str | None = None  # entity: qualified name; java: class key
    ns_parts: tuple[str, ...] = ()
    is_node: bool = False  # entity: the file is the asset's node.ndf
    is_manifest: bool = False  # package: the package's manifest.v3
    in_ns: bool = False  # below the package's ns folder


def classify_path(path: str, single_package: str | None = None) -> PathTarget:
    parts = split_path(path)
    if not parts or ".." in parts:
        return PathTarget("outside")
    if single_package is not None:
        pkg, rest = single_package, parts
    elif len(parts) < 2:
        return PathTarget("outside")  # a file directly in the Packages folder
    else:
        pkg, rest = parts[0], parts[1:]
    fname = rest[-1]
    if fname.lower().endswith(".bak"):
        return PathTarget("ignored", pkg)
    in_ns = rest[0].lower() == "ns"
    if in_ns:
        if len(rest) >= 3 and fname != FOLDER_FILE:
            d = rest[1:-1]
            qn = asset_qualified_name(d)
            return PathTarget("entity", pkg, qn, d, is_node=fname == NODE_FILE, in_ns=True)
        return PathTarget("package", pkg, in_ns=True)
    if fname.lower().endswith(".java") and not _SKIP_JAVA_DIRS.intersection(rest[:-1]):
        return PathTarget("java", pkg, java_class_key(rest))
    return PathTarget("package", pkg, is_manifest=rest == (MANIFEST,))


# ------------------------------------------------------------------------------------------------ mapping


def map_changes(
    changes: ChangeSet | Iterable[FileChange], single_package: str | None = None
) -> MappedChanges:
    """Group changed paths by package / entity, decide git states and exact renames (no database)."""
    meta: dict = {}
    if isinstance(changes, ChangeSet):
        meta = {"complete": changes.complete, "truncated": changes.truncated, "warnings": changes.warnings}
        changes = changes.changes
    ent_paths: dict[tuple[str, str], list[str]] = defaultdict(list)
    ent_parts: dict[tuple[str, str], tuple[str, ...]] = {}
    ent_node: dict[tuple[str, str], FileChange] = {}
    pkg_paths: dict[str, list[str]] = {}
    pkg_state: dict[str, str] = {}
    java: dict[tuple[str, str], list[str]] = defaultdict(list)
    ignored: list[str] = []
    outside: list[str] = []
    for ch in changes:
        t = classify_path(ch.path, single_package)
        if t.kind == "outside":
            outside.append(ch.path)
            continue
        if t.kind == "ignored":
            ignored.append(ch.path)
            continue
        assert t.package is not None
        pkg_paths.setdefault(t.package, [])
        if t.kind == "entity":
            key = (t.package, t.key or "")
            ent_paths[key].append(ch.path)
            ent_parts[key] = t.ns_parts
            if t.is_node:
                ent_node[key] = ch
        elif t.kind == "java":
            java[(t.package, t.key or "")].append(ch.path)
        else:
            pkg_paths[t.package].append(ch.path)
            if t.is_manifest and ch.status in (ADDED, DELETED):
                pkg_state[t.package] = ch.status

    entities: dict[tuple[str, str], EntityChange] = {}
    for key, paths in ent_paths.items():
        node = ent_node.get(key)
        state = node.status if node is not None and node.status in (ADDED, DELETED) else MODIFIED
        entities[key] = EntityChange(
            key[0], key[1], state, tuple(paths), ent_parts[key], confirmed=node is not None
        )

    # exact renames: a deleted node.ndf blob added again exactly once, and deleted exactly once
    deleted_by: dict[str, list[tuple[str, str]]] = defaultdict(list)
    added_by: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for key, node in ent_node.items():
        if node.status == DELETED and node.old_sha:
            deleted_by[node.old_sha].append(key)
        elif node.status == ADDED and node.new_sha:
            added_by[node.new_sha].append(key)
    renamed_away: dict[str, list[str]] = defaultdict(list)
    for sha, olds in deleted_by.items():
        news = added_by.get(sha, [])
        if len(olds) == 1 and len(news) == 1:
            old, new = olds[0], news[0]
            gone = entities.pop(old)
            e = entities[new]
            entities[new] = replace(e, state=RENAMED, renamed_from=old, paths=e.paths + gone.paths)
            if old[0] != new[0]:
                renamed_away[old[0]].append(old[1])

    return _assemble(entities, pkg_paths, pkg_state, renamed_away, java, ignored, outside, meta)


def _assemble(
    entities: dict[tuple[str, str], EntityChange],
    pkg_paths: dict[str, list[str]],
    pkg_state: dict[str, str],
    renamed_away: dict[str, list[str]],
    java: dict[tuple[str, str], list[str]],
    ignored: list[str],
    outside: list[str],
    meta: dict,
    pkg_scan: dict[str, tuple[bool, bool]] | None = None,
) -> MappedChanges:
    counts: dict[str, int] = defaultdict(int)
    for pkg, _ in entities:
        counts[pkg] += 1
    pkg_scan = pkg_scan or {}
    packages = tuple(
        PackageChange(
            name,
            pkg_state.get(name, MODIFIED),
            tuple(sorted(pkg_paths.get(name, ()))),
            counts[name],
            tuple(sorted(renamed_away.get(name, ()))),
            *pkg_scan.get(name, (False, False)),
        )
        for name in sorted(set(pkg_paths) | set(counts))
    )
    return MappedChanges(
        packages=packages,
        entities=tuple(replace(e, paths=tuple(sorted(e.paths))) for _, e in sorted(entities.items())),
        java=tuple(JavaChange(p, k, tuple(sorted(v))) for (p, k), v in sorted(java.items())),
        ignored=tuple(sorted(ignored)),
        outside=tuple(sorted(outside)),
        **meta,
    )


# ------------------------------------------------------------------------------------------------ scan


@dataclass(frozen=True)
class ScanAsset:
    id: str
    package: str
    qualified_name: str
    namespace_path: str
    name: str
    asset_type: str | None
    removed: bool


@dataclass
class ScanIndex:
    """What the last scan knows: ``packages`` name -> removed, and the assets of (some of) those packages."""

    packages: dict[str, bool]
    assets: list[ScanAsset]
    _by_key: dict[tuple[str, str], list[ScanAsset]] = field(default_factory=dict, init=False, repr=False)
    _by_fold: dict[tuple[str, str], list[ScanAsset]] = field(default_factory=dict, init=False, repr=False)
    _by_pkg: dict[str, list[ScanAsset]] = field(default_factory=dict, init=False, repr=False)
    _pkg_fold: dict[str, list[str]] = field(default_factory=dict, init=False, repr=False)

    def __post_init__(self) -> None:
        for a in self.assets:
            self._by_key.setdefault((a.package, a.qualified_name), []).append(a)
            self._by_fold.setdefault((a.package, a.qualified_name.casefold()), []).append(a)
            self._by_pkg.setdefault(a.package, []).append(a)
        for name in self.packages:
            self._pkg_fold.setdefault(name.casefold(), []).append(name)

    def package_name(self, name: str) -> str | None:
        """The scan's spelling of a package name: exact, else a unique case-insensitive match."""
        if name in self.packages:
            return name
        found = self._pkg_fold.get(name.casefold(), [])
        return found[0] if len(found) == 1 else None

    def lookup(self, package: str, qualified_name: str) -> list[ScanAsset]:
        rows = self._by_key.get((package, qualified_name))
        if rows:
            return rows
        rows = self._by_fold.get((package, qualified_name.casefold()), [])
        return rows if len({r.qualified_name for r in rows}) == 1 else []

    def package_assets(self, package: str) -> list[ScanAsset]:
        return self._by_pkg.get(package, [])


def load_scan_index(s: Session, instance_id: str, mapped: MappedChanges) -> ScanIndex:
    """Packages of the instance and the assets of the changed packages (removed ones included)."""
    packages = {
        n: r is not None
        for n, r in s.execute(
            select(Package.name, Package.removed_at).where(Package.instance_id == instance_id)
        )
    }
    probe = ScanIndex(packages, [])
    wanted = sorted({probe.package_name(p.name) or p.name for p in mapped.packages})
    assets: list[ScanAsset] = []
    for i in range(0, len(wanted), CHUNK):
        rows = s.execute(
            select(Asset.id, Asset.package_name, Asset.qualified_name, Asset.namespace_path, Asset.name,
                   Asset.asset_type, Asset.removed_at)
            .where(Asset.instance_id == instance_id, Asset.package_name.in_(wanted[i:i + CHUNK]))
        )
        assets.extend(ScanAsset(a, p, q, ns, n, t, r is not None) for a, p, q, ns, n, t, r in rows)
    for a in assets:  # assets of a package without a package row
        packages.setdefault(a.package, a.removed)
    return ScanIndex(packages, assets)


def _attach(e: EntityChange, rows: list[ScanAsset]) -> EntityChange:
    alive = [r for r in rows if not r.removed]
    use = alive or rows
    return replace(
        e,
        qualified_name=use[0].qualified_name if use else e.qualified_name,
        asset_ids=tuple(sorted(r.id for r in use)),
        asset_type=use[0].asset_type if use else None,
        in_scan=bool(alive),
        removed_in_scan=bool(rows) and not alive,
    )


def resolve(
    mapped: MappedChanges,
    index: ScanIndex,
    single_package: str | None = None,
    is_asset_file: Callable[[str], bool] | None = None,
    is_package: Callable[[str], bool] | None = None,
) -> MappedChanges:
    """Attach the last scan's assets, attribute Java sources and stray files, drop non-package folders.

    * An entity found in the scan gets its asset ids / type / ``in_scan``. One not found is kept (as a ghost)
      when its ``node.ndf`` is in the change set, or when ``is_asset_file(<dir>/node.ndf)`` says git has that
      file (path relative to the scanned folder, as spelled in git; typically "exists in the ``to`` or the
      base tree", see ``GitRepository.has_file``). Otherwise its files go to the nearest ancestor asset
      directory (changed, scanned or with a ``node.ndf`` in git), or become package-level changes.
    * Java sources go to the class's services (``class_owners``), else become package-level changes.
    * In multi-package mode a top-level folder the scan does not know and whose changes touch neither its
      ``manifest.v3`` nor ``ns`` (and lost no entity to an exact rename) is not a package: its paths go to
      ``outside`` - unless ``is_package(<folder>)`` says git has its ``manifest.v3`` (typically in the ``to``
      or the base tree), so a real package that was never scanned stays a package.
    """
    canon: dict[str, str] = {p.name: index.package_name(p.name) or p.name for p in mapped.packages}
    for e in mapped.entities:
        canon.setdefault(e.package, index.package_name(e.package) or e.package)
    for j in mapped.java:
        canon.setdefault(j.package, index.package_name(j.package) or j.package)

    pkg_paths: dict[str, list[str]] = defaultdict(list)
    pkg_state: dict[str, str] = {}
    renamed_away: dict[str, list[str]] = defaultdict(list)
    for p in mapped.packages:
        name = canon[p.name]
        pkg_paths[name].extend(p.paths)
        if p.state != MODIFIED:
            pkg_state[name] = p.state
        renamed_away[name].extend(p.renamed_away)

    entities: dict[tuple[str, str], EntityChange] = {}
    pending: list[EntityChange] = []
    for e in mapped.entities:
        pkg = canon[e.package]
        rf = e.renamed_from
        if rf is not None:
            rf = (canon.get(rf[0], index.package_name(rf[0]) or rf[0]), rf[1])
        e = replace(e, package=pkg, renamed_from=rf)
        rows = index.lookup(pkg, e.qualified_name)
        if rows:
            e = _attach(e, rows)
        elif not e.confirmed:
            pending.append(e)
            continue
        _merge(entities, e)

    for e in pending:  # unknown asset: node.ndf in git, else nearest ancestor asset, else package-level
        # directory of the asset as spelled in git (tree lookups are case-sensitive)
        git_dir = split_path(e.paths[0])[:-1]
        target = None
        for k in range(len(e.ns_parts), 0, -1):
            qn = asset_qualified_name(e.ns_parts[:k])
            if k < len(e.ns_parts):
                if (e.package, qn) in entities:
                    target = entities[(e.package, qn)]
                    break
                rows = index.lookup(e.package, qn)
                if rows:
                    target = _attach(EntityChange(e.package, qn, MODIFIED, (), e.ns_parts[:k]), rows)
                    break
            node = "/".join(git_dir[: len(git_dir) - (len(e.ns_parts) - k)] + (NODE_FILE,))
            if is_asset_file is not None and is_asset_file(node):
                target = EntityChange(e.package, qn, MODIFIED, (), e.ns_parts[:k])
                break
        if target is None:
            pkg_paths[e.package].extend(e.paths)
        else:
            _merge(entities, replace(target, paths=e.paths, from_java=False))

    for j in mapped.java:
        pkg = canon[j.package]
        scanned = index.package_assets(pkg)
        alive = [a for a in scanned if not a.removed]
        owners = _owners(alive, j.class_key) or _owners(scanned, j.class_key)
        if not owners:
            pkg_paths[pkg].extend(j.paths)
            continue
        by_qn: dict[str, list[ScanAsset]] = defaultdict(list)
        for a in owners:
            by_qn[a.qualified_name].append(a)
        for qn, rows in by_qn.items():
            e = _attach(EntityChange(pkg, qn, MODIFIED, j.paths, from_java=True), rows)
            _merge(entities, e)

    outside = list(mapped.outside)
    if single_package is None:
        for name in list(pkg_paths):
            known = name in index.packages
            evidence = (
                name in pkg_state
                or bool(renamed_away.get(name))
                or any(k[0] == name for k in entities)
                or any(classify_path(p).in_ns or classify_path(p).is_manifest for p in pkg_paths[name])
            )
            if not known and not evidence and not (is_package is not None and is_package(name)):
                outside.extend(pkg_paths.pop(name))
    pkg_scan = {
        n: (n in index.packages and not index.packages[n], index.packages.get(n, False))
        for n in set(pkg_paths) | {k[0] for k in entities}
    }
    meta = {"complete": mapped.complete, "truncated": mapped.truncated, "warnings": mapped.warnings}
    return _assemble(
        entities, pkg_paths, pkg_state, renamed_away, {}, list(mapped.ignored), outside, meta, pkg_scan
    )


def _owners(assets: list[ScanAsset], class_key: str) -> list[ScanAsset]:
    code = [CodeAsset(a.qualified_name, a.asset_type, a.namespace_path, a.name, False) for a in assets]
    picked = {(c.qualified_name, c.asset_type) for c in class_owners(code, class_key)}
    return [a for a in assets if (a.qualified_name, a.asset_type) in picked]


def _merge(entities: dict[tuple[str, str], EntityChange], e: EntityChange) -> None:
    key = (e.package, e.qualified_name)
    old = entities.get(key)
    if old is None:
        entities[key] = e
        return
    entities[key] = replace(
        old,
        paths=tuple(dict.fromkeys(old.paths + e.paths)),
        from_java=old.from_java or e.from_java,
        confirmed=old.confirmed or e.confirmed,
    )
