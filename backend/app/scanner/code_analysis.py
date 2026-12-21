"""Text search for references in code the structured files do not describe (Java, adapter services, triggers).

GENERIC and UNVERIFIED against real packages: it does not parse Java. It looks for strings that equal the
qualified name of an asset the scan already knows (``ns.folder:service``, or the two literals
``"ns.folder", "service"`` as passed to ``Service.doInvoke``). Only names that exist in the inventory are
reported, and every hit is stored as ``inferred`` with file and line as evidence. Names built at runtime
(concatenation, configuration values) cannot be found.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import os
import re
import stat
import zlib
from bisect import bisect_right
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

MAX_FILE_BYTES = 5_000_000
EVIDENCE_SOURCE = "local_folder:code_text"

# Name characters. The search is anchored on ':' and expands a bounded distance left and right: a pattern
# with an unbounded run in front of ':' is quadratic on long unbroken text (a base64 blob froze the whole
# server, because Python's regex engine holds the interpreter lock while matching).
_LEFT_OK = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$.-")
_RIGHT_OK = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$-")
_FIRST_OK = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_")
MAX_LEFT = 400
MAX_RIGHT = 200
_PAIR_RE = re.compile(r'"([A-Za-z_][\w$.\-]{0,400})"\s{0,20},\s{0,20}"([A-Za-z_][\w$\-]{0,200})"')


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
    relationship_type: str  # invokes (from Java) | references | uses_connection (from node files)
    file: str  # relative to the package folder
    line: int
    via: str | None = None  # e.g. IRTNODE_PROPERTY when the name was found in a decoded field


def _qualified_names_at_colons(text: str):
    """Yield (name, position) for every ``left:right`` made of name characters around a ':'."""
    pos = text.find(":")
    while pos != -1:
        lo = pos
        while lo > 0 and pos - lo < MAX_LEFT and text[lo - 1] in _LEFT_OK:
            lo -= 1
        while lo < pos and text[lo] not in _FIRST_OK:  # a name starts with a letter or underscore
            lo += 1
        hi = pos + 1
        while hi < len(text) and hi - pos <= MAX_RIGHT and text[hi] in _RIGHT_OK:
            hi += 1
        if lo < pos and hi > pos + 1 and text[pos + 1] in _FIRST_OK:
            yield text[lo:hi], lo
        pos = text.find(":", pos + 1)


def find_name_positions(
    text: str, known: set[str], folded: dict[str, str] | None = None
) -> list[tuple[str, int]]:
    """(qualified name, character offset) of every known asset name in ``text``. Linear in len(text).

    ``folded`` maps lower-case name -> real name (only names that are unique ignoring case): when given, a
    name that differs from an asset only in letter case is also reported, under the asset's real name."""
    if ":" not in text and '"' not in text:
        return []
    hits: dict[tuple[str, int], None] = {}
    for name, pos in _qualified_names_at_colons(text):
        if name in known:
            hits[(name, pos)] = None
        elif folded is not None and name.lower() in folded:
            hits[(folded[name.lower()], pos)] = None
    for m in _PAIR_RE.finditer(text):
        qn = f"{m.group(1)}:{m.group(2)}"
        if qn in known:
            hits[(qn, m.start())] = None
    return list(hits)


def find_names(text: str, known: set[str]) -> list[tuple[str, int]]:
    """(qualified name, line) for every known asset name mentioned in ``text``."""
    found = find_name_positions(text, known)
    if not found:
        return []
    newlines = [i for i, c in enumerate(text) if c == "\n"]
    return list(dict.fromkeys((qn, bisect_right(newlines, pos - 1) + 1) for qn, pos in found))


# --- IRTNODE_PROPERTY: adapter / connection settings, base64 encoded in node.ndf (format UNVERIFIED) -------
IRT_FIELD = "IRTNODE_PROPERTY"
MAX_B64_CHARS = 2_000_000  # a real adapter blob is a few KB
MAX_DECODED = 1_000_000
_B64_OK = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=")
_NONPRINT_RE = re.compile(r"[^\x20-\x7e\u00a0-\uffff\t]+")


_XML_BREAKS = ("&#xD;", "&#xA;", "&#13;", "&#10;", "&#xd;", "&#xa;", "\r", "\n", " ", "\t")


MAX_PAYLOADS_PER_FILE = 200


def irtnode_payloads(text: str):
    """Yield (base64 text, line) of every IRTNODE_PROPERTY value in a node file. Linear in len(text): the
    search resumes after each value it consumed, and stops at the first marker with no value after it."""
    pos = text.find(IRT_FIELD)
    line, line_pos, yielded, budget = 1, 0, 0, 4 * MAX_B64_CHARS
    while pos != -1 and yielded < MAX_PAYLOADS_PER_FILE:
        gt = text.find(">", pos)
        if gt == -1:
            return
        lt = text.find("<", gt + 1)
        if lt == -1:
            return
        if 0 < lt - gt - 1 <= MAX_B64_CHARS and text[gt - 1] != "/":
            payload = text[gt + 1 : lt]
            budget -= len(payload)
            if budget < 0:
                return
            for brk in _XML_BREAKS:  # line breaks inside the value, plain or as XML character references
                payload = payload.replace(brk, "")
            if payload and all(c in _B64_OK for c in payload):
                line += text.count("\n", line_pos, pos)
                line_pos = pos
                yielded += 1
                yield payload, line
        pos = text.find(IRT_FIELD, lt)


def _printable_runs(text: str) -> list[str]:
    runs: list[str] = []
    for run in _NONPRINT_RE.split(text):
        # a length/marker byte in front of or behind a string can be printable and stick to it
        for lead in (0, 1, 2):
            if len(run) - lead >= 3:
                runs.append(run[lead:])
    return runs


def _trimmed(run: str) -> list[str]:
    return [run[:-1], run[:-2]] if len(run) > 4 else []


def decode_irtnode(b64: str) -> str | None:
    """base64 -> (gzip/zlib if compressed) -> text of every readable string in the bytes.

    The content is a binary serialisation (Java-style) with strings in between; some are one byte per
    character, some UTF-16. So the bytes are read several ways and all the readable runs are joined:
    as single-byte text, with NUL bytes removed (UTF-16 of ASCII text), and as UTF-16 in both byte orders.
    """
    try:
        raw = base64.b64decode(b64 + "=" * (-len(b64) % 4), validate=True)
    except (binascii.Error, ValueError):
        return None
    try:
        if raw[:2] == b"\x1f\x8b":
            raw = zlib.decompressobj(31).decompress(raw, MAX_DECODED)
        elif raw[:1] == b"\x78":
            raw = zlib.decompressobj().decompress(raw, MAX_DECODED)
    except zlib.error:
        pass  # not compressed after all: use the bytes as they are
    raw = raw[:MAX_DECODED]
    views = [raw.decode("latin-1")]
    if b"\x00" in raw:
        views.append(raw.replace(b"\x00", b"").decode("latin-1"))
        for enc in ("utf-16-be", "utf-16-le"):
            for start in (0, 1):
                views.append(raw[start:].decode(enc, errors="ignore"))
    lines: list[str] = []
    for v in views:
        lines.extend(_printable_runs(v))
    return "\n".join(dict.fromkeys(lines))


def names_in_decoded(
    decoded: str, known: set[str], folded: dict[str, str] | None = None
) -> list[tuple[str, int]]:
    """Known names in the decoded text of IRTNODE_PROPERTY: (name, offset).

    A marker byte behind a string can be printable and stick to the name (``...Orbit2SQLt``). So a line
    that matches nothing is tried again without its last one or two characters. That fallback is only
    used when the line has no match of its own, so ``getOrders`` is never reported as ``getOrder``."""
    out: dict[tuple[str, int], None] = {}
    offset = 0
    for line in decoded.split("\n"):
        hits = find_name_positions(line, known, folded)
        if not hits:
            for t in _trimmed(line):
                hits = find_name_positions(t, known, folded)
                if hits:
                    break
        for qn, _pos in hits:
            out[(qn, offset)] = None
        offset += len(line) + 1
    return list(out)


def _read(path: Path) -> str | None:
    """Text of a regular file of at most MAX_FILE_BYTES, else None. Never follows a link and never blocks
    on a FIFO/device (O_NONBLOCK, then the opened handle must be a regular file); bounded read."""
    try:
        flags = os.O_RDONLY
        for extra in ("O_NOFOLLOW", "O_NONBLOCK", "O_BINARY"):  # absent on some platforms
            flags |= getattr(os, extra, 0)
        fd = os.open(path, flags)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_FILE_BYTES:
                return None
            with os.fdopen(fd, "rb", closefd=False) as f:
                data = f.read(MAX_FILE_BYTES + 1)
        finally:
            os.close(fd)
        return None if len(data) > MAX_FILE_BYTES else data.decode("utf-8", errors="replace")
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


def package_fingerprint(pkg_dir: Path, assets: Iterable[CodeAsset]) -> str:
    """Hash of path, size and modification time of every file the search would read (no file is opened)."""
    h = hashlib.sha256()

    def add(path: Path) -> None:
        try:
            st = path.stat()
            h.update(f"{path.relative_to(pkg_dir).as_posix()}|{st.st_size}|{st.st_mtime_ns}\n".encode())
        except OSError:
            h.update(f"{path}|missing\n".encode())

    for dirpath, dirnames, filenames in os.walk(pkg_dir, followlinks=False):
        if Path(dirpath) == pkg_dir and "ns" in dirnames:
            dirnames.remove("ns")
        dirnames[:] = sorted(d for d in dirnames if d not in (".git", "node_modules"))
        for f in sorted(filenames):
            if f.lower().endswith(".java"):
                add(Path(dirpath) / f)
    for a in sorted(assets, key=lambda x: x.qualified_name):
        if not a.skip_text:
            add(pkg_dir.joinpath("ns", *[p for p in a.namespace_path.split(".") if p], a.name, "node.ndf"))
    return h.hexdigest()


# --- Java sources ------------------------------------------------------------------------------------------
# A Java service lives in a class named after its FOLDER (code/source/a/b/Util.java for folder a.b.Util); each
# service is a method of that class named like the service. The file is tokenised once (linear: strings and
# comments are skipped, braces are counted) to find the member bodies, so a name found inside the method of
# one service is attributed to THAT service only. Names outside the service methods (helpers, fields) could
# belong to any service of the class and are attributed to all of them (never less than before).
_DELIM = re.compile(r"//|/\*|\"|'|[{}]")
_QUOTE_END = {'"': re.compile(r'[\\"]'), "'": re.compile(r"[\\']")}
MAX_HEADER = 2000  # characters of a method header that are looked at


def _skip_quoted(text: str, pos: int, quote: str, eol: int) -> int:
    """Index just after the string/char literal opening at ``pos`` (``eol``: end of its line). A literal never
    spans a line, so an unterminated one ends at the line end (never re-scanned: linear)."""
    pat = _QUOTE_END[quote]
    j = pos + 1
    while True:
        m = pat.search(text, j, eol)
        if m is None:
            return eol
        if m.group() == quote:
            return m.end()
        j = m.end() + 1  # backslash: skip the escaped character


def _member_name(header: str) -> str | None:
    """Name of the method whose header (the text before its '{') is given; None for blocks and classes."""
    header = header[-MAX_HEADER:]
    header = header[header.rfind(";") + 1 :]
    cut = header.find("throws")
    if cut != -1:
        header = header[:cut]
    k = header.rfind("(")
    while k != -1:
        j = k
        while j > 0 and header[j - 1].isspace():
            j -= 1
        e = j
        while j > 0 and (header[j - 1].isalnum() or header[j - 1] in "_$"):
            j -= 1
        if j < e and not header[j].isdigit():
            return header[j:e]
        k = header.rfind("(", 0, k)
    return None


def java_members(text: str) -> list[tuple[str, int, int]]:
    """(method name, start, end) of every member of the top-level class, in file order. Linear."""
    out: list[tuple[str, int, int]] = []
    depth = 0
    header_start = 0
    name: str | None = None
    start = 0
    i = 0
    n = len(text)
    eol = -1  # end of the current line, found once per line (not once per quote)
    while i < n:
        m = _DELIM.search(text, i)
        if m is None:
            break
        tok, pos = m.group(), m.start()
        if tok == "//":
            j = text.find("\n", pos)
            i = n if j == -1 else j + 1
        elif tok == "/*":
            j = text.find("*/", pos + 2)
            i = n if j == -1 else j + 2
        elif tok in ('"', "'"):
            if eol < pos:
                eol = text.find("\n", pos)
                if eol == -1:
                    eol = n
            i = _skip_quoted(text, pos, tok, eol)
        elif tok == "{":
            if depth == 1:
                name, start = _member_name(text[max(header_start, pos - MAX_HEADER) : pos]), pos + 1
            elif depth == 0:
                header_start = pos + 1
            depth += 1
            i = pos + 1
        else:  # "}"
            depth = max(0, depth - 1)
            if depth == 1:
                if name is not None:
                    out.append((name, start, pos))
                name = None
                header_start = pos + 1
            i = pos + 1
    return out


def _line_of(newlines: list[int], pos: int) -> int:
    return bisect_right(newlines, pos - 1) + 1


@dataclass
class PackageAnalysis:
    refs: list[CodeRef]
    warnings: list[str]
    searched: set[str]  # qualified names whose Java source / node file was read and searched
    missing_source: set[str]  # Java services whose source file was not found or not readable


def _is_java(a: CodeAsset) -> bool:
    return (a.asset_type or "").lower().startswith("java")


def class_owners(assets: Iterable[CodeAsset], class_key: str) -> list[CodeAsset]:
    """Assets a Java class (``java_class_key``) belongs to, as ``analyse_package_ex`` decides: the java-typed
    services of that folder, or, when the folder has none typed "java", every asset of the folder."""
    in_folder = [a for a in assets if a.namespace_path == class_key]
    java = [a for a in in_folder if _is_java(a)]
    return java or in_folder


def _java_files(pkg_dir: Path, wanted: set[str]) -> tuple[dict[str, list[Path]], int]:
    """Paths of the .java files whose class key is in ``wanted`` (none is opened) and the count of others."""
    found: dict[str, list[Path]] = {}
    other = 0
    for dirpath, dirnames, filenames in os.walk(pkg_dir, followlinks=False):
        if Path(dirpath) == pkg_dir and "ns" in dirnames:
            dirnames.remove("ns")
        dirnames[:] = [d for d in dirnames if d not in (".git", "node_modules")]
        for f in filenames:
            if not f.lower().endswith(".java"):
                continue
            path = Path(dirpath) / f
            key = java_class_key(path.relative_to(pkg_dir).parts)
            if key in wanted:
                found.setdefault(key, []).append(path)
            else:
                other += 1
    return found, other


def analyse_package_ex(pkg_dir: Path, assets: Iterable[CodeAsset], known: set[str]) -> PackageAnalysis:
    assets = list(assets)
    java_by_ns: dict[str, list[CodeAsset]] = {}
    for a in assets:
        if _is_java(a):
            java_by_ns.setdefault(a.namespace_path, []).append(a)
    # A folder with a class file but no service typed "java": the type value is unverified, so every asset of
    # the folder is treated as an owner (as before). Those are never reported as "source missing".
    owners_by_ns = dict(java_by_ns)
    for a in assets:
        if not _is_java(a) and a.namespace_path not in java_by_ns:
            owners_by_ns.setdefault(a.namespace_path, []).append(a)
    refs: dict[tuple, CodeRef] = {}
    lowered: dict[str, list[str]] = {}
    for k in known:
        lowered.setdefault(k.lower(), []).append(k)
    folded = {k: v[0] for k, v in lowered.items() if len(v) == 1}
    warnings: list[str] = []
    searched: set[str] = set()
    missing: set[str] = {a.qualified_name for owners in java_by_ns.values() for a in owners}

    # 1) Java sources: only files that belong to a service folder are read at all.
    if owners_by_ns:
        files, other = _java_files(pkg_dir, set(owners_by_ns))
        for key, paths in files.items():
            owners = owners_by_ns[key]
            by_name: dict[str, list[CodeAsset]] = {}
            for o in owners:
                by_name.setdefault(o.name, []).append(o)
            for path in paths:
                text = _read(path)
                if text is None:
                    continue
                for o in owners:
                    if _is_java(o):
                        searched.add(o.qualified_name)
                        missing.discard(o.qualified_name)
                hits = find_name_positions(text, known)
                if not hits:
                    continue
                rel = path.relative_to(pkg_dir).as_posix()
                newlines = [i for i, c in enumerate(text) if c == "\n"]
                members = [(nm, a, b) for nm, a, b in java_members(text) if nm in by_name]
                starts = [m[1] for m in members]
                for qn, pos in hits:
                    line = _line_of(newlines, pos)
                    k = bisect_right(starts, pos) - 1
                    if k >= 0 and pos < members[k][2]:
                        targets = by_name[members[k][0]]  # inside the method of one service
                    else:
                        targets = owners  # helper / field / unrecognised: any service of the class may use it
                    for o in targets:
                        if qn != o.qualified_name:
                            refs.setdefault((o.qualified_name, qn, "invokes"),
                                            CodeRef(o.qualified_name, o.asset_type, qn, "invokes", rel, line))
        if other:
            warnings.append(
                f"{pkg_dir.name}: {other} Java file(s) do not belong to any service folder of the package "
                "and were not searched"
            )

    # 2) node files of everything the structured parse does not read (adapter services, triggers, ...)
    for a in assets:
        if a.skip_text or _is_java(a):  # flows/documents are structural; Java services are read above
            continue
        node = pkg_dir.joinpath("ns", *[p for p in a.namespace_path.split(".") if p], a.name, "node.ndf")
        text = _read(node)
        if text is None:
            continue
        searched.add(a.qualified_name)
        rel_path = node.relative_to(pkg_dir).as_posix()
        for qn, line in find_names(text, known):
            if qn != a.qualified_name:
                refs.setdefault((a.qualified_name, qn, "references"),
                                CodeRef(a.qualified_name, a.asset_type, qn, "references", rel_path, line))
        for payload, line in irtnode_payloads(text):
            decoded = decode_irtnode(payload)
            if not decoded:
                continue
            for qn, pos in names_in_decoded(decoded, known, folded):
                if qn == a.qualified_name:
                    continue
                # "connectionName" shortly before the name: the adapter service uses that connection
                before = decoded[max(0, pos - 160) : pos]
                rel = "uses_connection" if "connectionName" in before else "references"
                refs.setdefault((a.qualified_name, qn, rel),
                                CodeRef(a.qualified_name, a.asset_type, qn, rel, rel_path, line, IRT_FIELD))
    return PackageAnalysis(list(refs.values()), warnings, searched, missing)


def analyse_package(
    pkg_dir: Path, assets: Iterable[CodeAsset], known: set[str]
) -> tuple[list[CodeRef], list[str]]:
    """Returns (references, warnings). ``assets`` are the live assets of this package."""
    r = analyse_package_ex(pkg_dir, assets, known)
    return r.refs, r.warnings
