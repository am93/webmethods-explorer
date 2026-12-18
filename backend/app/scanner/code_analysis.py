"""Text search for references in code the structured files do not describe (Java, adapter services, triggers).

GENERIC and UNVERIFIED against real packages: it does not parse Java. It looks for strings that equal the
qualified name of an asset the scan already knows (``ns.folder:service``, or the two literals
``"ns.folder", "service"`` as passed to ``Service.doInvoke``). Only names that exist in the inventory are
reported, and every hit is stored as ``inferred`` with file and line as evidence. Names built at runtime
(concatenation, configuration values) cannot be found.
"""
from __future__ import annotations

import os
import re
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

MAX_FILE_BYTES = 5_000_000
EVIDENCE_SOURCE = "local_folder:code_text"

_QN_RE = re.compile(r"[A-Za-z_][\w$.\-]*:[A-Za-z_][\w$\-]*")
_PAIR_RE = re.compile(r'"([A-Za-z_][\w$.\-]*)"\s*,\s*"([A-Za-z_][\w$\-]*)"')


@dataclass(frozen=True)
class CodeAsset:
    """What the analysis needs to know about an asset already in the inventory."""

    qualified_name: str
    asset_type: str | None
    namespace_path: str
    name: str
    skip_text: bool  # flow services / document types are analysed structurally


@dataclass(frozen=True)
class CodeRef:
    owner_qualified_name: str
    owner_type: str | None
    target_qualified_name: str
    relationship_type: str  # invokes (from Java) | references (from node files)
    file: str  # relative to the package folder
    line: int


def find_names(text: str, known: set[str]) -> list[tuple[str, int]]:
    """(qualified name, line) for every known asset name mentioned in ``text``."""
    hits: dict[tuple[str, int], None] = {}

    def line_of(pos: int) -> int:
        return text.count("\n", 0, pos) + 1

    for m in _QN_RE.finditer(text):
        if m.group(0) in known:
            hits[(m.group(0), line_of(m.start()))] = None
    for m in _PAIR_RE.finditer(text):
        qn = f"{m.group(1)}:{m.group(2)}"
        if qn in known:
            hits[(qn, line_of(m.start()))] = None
    return list(hits)


def _read(path: Path) -> str | None:
    try:
        if path.is_symlink() or path.stat().st_size > MAX_FILE_BYTES:
            return None
        return path.read_bytes().decode("utf-8", errors="replace")
    except OSError:
        return None


def java_class_key(rel_parts: tuple[str, ...]) -> str:
    """``code/source/a/b/Util.java`` -> ``a.b.Util`` (the folder a Java service lives in)."""
    parts = list(rel_parts)
    for marker in ("source", "src"):
        if marker in parts[:-1]:
            parts = parts[parts.index(marker) + 1 :]
            break
    if parts:
        parts[-1] = os.path.splitext(parts[-1])[0]
    return ".".join(parts)


def analyse_package(
    pkg_dir: Path, assets: Iterable[CodeAsset], known: set[str]
) -> tuple[list[CodeRef], list[str]]:
    """Returns (references, warnings). ``assets`` are the live assets of this package."""
    assets = list(assets)
    by_ns: dict[str, list[CodeAsset]] = {}
    for a in assets:
        by_ns.setdefault(a.namespace_path, []).append(a)
    refs: dict[tuple, CodeRef] = {}
    warnings: list[str] = []
    unattributed = 0

    # 1) Java sources (anywhere in the package except the namespace tree)
    for dirpath, dirnames, filenames in os.walk(pkg_dir, followlinks=False):
        if Path(dirpath) == pkg_dir and "ns" in dirnames:
            dirnames.remove("ns")
        dirnames[:] = [d for d in dirnames if d not in (".git", "node_modules")]
        for f in filenames:
            if not f.lower().endswith(".java"):
                continue
            path = Path(dirpath) / f
            text = _read(path)
            if text is None:
                continue
            rel = path.relative_to(pkg_dir)
            hits = find_names(text, known)
            if not hits:
                continue
            owners = by_ns.get(java_class_key(rel.parts), [])
            if not owners:
                unattributed += 1
                continue
            for qn, line in hits:
                for o in owners:
                    if qn != o.qualified_name:
                        key = (o.qualified_name, qn, "invokes")
                        refs.setdefault(key, CodeRef(o.qualified_name, o.asset_type, qn, "invokes",
                                                     rel.as_posix(), line))

    # 2) node files of everything the structured parse does not read (adapter services, triggers, ...)
    for a in assets:
        if a.skip_text:
            continue
        node = pkg_dir.joinpath("ns", *[p for p in a.namespace_path.split(".") if p], a.name, "node.ndf")
        text = _read(node)
        if text is None:
            continue
        for qn, line in find_names(text, known):
            if qn != a.qualified_name:
                refs.setdefault((a.qualified_name, qn, "references"),
                                CodeRef(a.qualified_name, a.asset_type, qn, "references",
                                        node.relative_to(pkg_dir).as_posix(), line))
    if unattributed:
        warnings.append(
            f"{pkg_dir.name}: {unattributed} Java file(s) mention known services but could not be matched to "
            "a service folder, so those references were not recorded"
        )
    return list(refs.values()), warnings
