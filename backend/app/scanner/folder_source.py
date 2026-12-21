"""Inventory source that reads a COPY of an Integration Server ``packages`` folder (read-only).

Nothing here talks to a server and nothing is ever written to the folder.

File formats below were taken from real files of an IS 11.1 package repository (samples supplied by
the user); anything not seen in those samples is marked ``UNVERIFIED`` and is surfaced to the user
(``references_error`` / warnings) instead of being guessed:

* ``<package>/manifest.v3``  - ``<Values version="2.0">`` XML: ``enabled`` (yes/no), ``version``,
  ``system_package``, startup/shutdown services, ``requires``, ``listACL``.
* ``<package>/ns/<a>/<b>/<name>/node.ndf`` - one directory per ASSET. Qualified name =
  folders joined with ``.`` + ``:`` + asset directory name (``ns/acm/api/pub/apiTemplate`` ->
  ``acm.api.pub:apiTemplate``; matches ``INVOKE SERVICE="acm.utils2.serviceJournal:storeServiceJournal"``).
  Top-level values: ``svc_type`` (``flow``...), ``svc_subtype``, ``svc_sigtype``, ``svc_sig`` (record) for
  services; ``node_type`` (``record`` = document type) otherwise.
* ``<dir>/node.idf`` - a FOLDER (namespace) node (``node_type`` = ``interface``). Not an asset.
* ``<asset dir>/flow.xml`` - flow service body. ``INVOKE``/``MAPINVOKE`` elements carry ``SERVICE="ns:name"``.
* ``*.bak`` and any other file are ignored.

Dependencies found are STATIC (read from files): ``invokes`` (flow steps) and ``uses_document``
(``rec_ref`` values - VERIFIED on a real ``node.ndf``: every ``recref`` field of ``svc_sig/sig_in`` and
``sig_out`` carries ``<value name="rec_ref">ns:docType</value>``; also looked for in ``flow.xml``
pipeline maps, where it is UNVERIFIED) and ``invokes`` from a circuit breaker's ``serviceToInvoke``
(UNVERIFIED format).
Calls made from inside Java/C/adapter code are NOT visible: such assets carry a
``references_error`` saying so.
"""
from __future__ import annotations

import asyncio
import errno
import hashlib
import os
import re
import stat
import threading
import xml.etree.ElementTree as ET
from collections import Counter
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.scanner.inventory_source import (
    AssetKey,
    PackageInfo,
    RawAsset,
    RawEntry,
    SourceError,
)
from app.security import sanitize_node_values

MAX_FILE_BYTES = 50 * 1024 * 1024
NODE_FILE, FLOW_FILE, FOLDER_FILE, MANIFEST = "node.ndf", "flow.xml", "node.idf", "manifest.v3"
_DTD_RE = re.compile(rb"<!\s*(doctype|entity)", re.IGNORECASE)
_TYPE_VALUE_RE = re.compile(r"[A-Za-z0-9_ .-]{1,30}")
_DTD_TEXT_RE = re.compile(r"<!\s*(doctype|entity)", re.IGNORECASE)
SERVICE_ATTRS = ("SERVICE",)  # INVOKE and MAPINVOKE both use this attribute


class FolderParseError(Exception):
    pass


def _has_dtd(data: bytes) -> bool:
    if _DTD_RE.search(data):
        return True
    # UTF-16/32 files are not ASCII-compatible: look at the decoded text as well
    if data[:2] in (b"\xff\xfe", b"\xfe\xff") or b"\x00" in data[:64]:
        for enc in ("utf-16", "utf-32"):
            try:
                if _DTD_TEXT_RE.search(data.decode(enc, errors="ignore")):
                    return True
            except (UnicodeError, LookupError):
                continue
    return False


class ScanStopped(SourceError):
    """The scan was cancelled while a package was being read: the partial result must be dropped."""

    retryable = False


@dataclass
class ReadStats:
    """What a scan read from disk (counts only; no names, no contents)."""

    files_opened: int = 0
    bytes_read: int = 0


@dataclass
class _Loaded:
    """Outcome of reading ONE file: the digest and the parsed tree always come from the same bytes."""

    root: ET.Element | None = None
    digest: str | None = None  # sha256 hex of the file bytes; None when the file was not (fully) read
    error: str | None = None  # message of the FolderParseError this file used to raise


def _nofollow_opener(path: str, flags: int) -> int:
    # O_NOFOLLOW (POSIX) closes the window between the symlink check and the open. FileIO adds O_BINARY
    # itself on Windows before calling the opener, so no newline translation can alter the digest.
    # O_NONBLOCK: opening a FIFO named node.ndf must not block a reader thread forever (regular files and
    # directories are unaffected); the caller then refuses anything that is not a regular file.
    return os.open(path, flags | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))


def _too_large(name: str) -> str:
    return f"{name}: file larger than {MAX_FILE_BYTES // (1024 * 1024)} MB, skipped"


def _load_xml(path: str, name: str, is_symlink: bool | None, stats: ReadStats) -> _Loaded:
    """Read ``path`` exactly once: sha256 + DTD check + parse all use the same bytes.

    Error messages are the ones ``_read_xml`` always produced. ``is_symlink`` is the cached answer of a
    ``DirEntry`` (no extra system call); ``None`` means "ask the file system".
    """
    if is_symlink is None:
        is_symlink = os.path.islink(path)
    if is_symlink:  # never follow links out of the package (could read arbitrary files)
        return _Loaded(error=f"{name}: symbolic links are not followed")
    try:
        with open(path, "rb", buffering=0, opener=_nofollow_opener) as f:
            stats.files_opened += 1
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode):  # directory, FIFO, device ...: same texts as before
                kind = "IsADirectoryError" if stat.S_ISDIR(st.st_mode) else "OSError"
                return _Loaded(error=f"{name}: cannot read ({kind})")
            if st.st_size <= MAX_FILE_BYTES:
                # Bounded: a file that grows while it is read can never use more than MAX_FILE_BYTES + 1.
                buf = bytearray()
                while len(buf) <= MAX_FILE_BYTES:
                    chunk = f.read(min(1 << 20, MAX_FILE_BYTES + 1 - len(buf)))
                    if not chunk:
                        break
                    buf += chunk
                if len(buf) <= MAX_FILE_BYTES:
                    data = bytes(buf)
                    stats.bytes_read += len(data)
                    return _parse_loaded(data, hashlib.sha256(data).hexdigest(), name)
                h = hashlib.sha256(buf)  # grew past the cap while being read: hash on, never parse
                stats.bytes_read += len(buf)
                del buf
                try:
                    while chunk := f.read(1 << 20):
                        h.update(chunk)
                        stats.bytes_read += len(chunk)
                except OSError:
                    return _Loaded(error=_too_large(name))
                return _Loaded(digest=h.hexdigest(), error=_too_large(name))
            # Oversized: never parsed or held in memory, but the digest stays what it always was.
            try:
                h = hashlib.sha256()
                while chunk := f.read(1 << 20):
                    h.update(chunk)
                    stats.bytes_read += len(chunk)
                digest = h.hexdigest()
            except OSError:
                digest = None
            return _Loaded(digest=digest, error=_too_large(name))
    except OSError as exc:
        if exc.errno == errno.ELOOP:  # O_NOFOLLOW refused a link that appeared after the directory listing
            return _Loaded(error=f"{name}: symbolic links are not followed")
        return _Loaded(error=f"{name}: cannot read ({type(exc).__name__})")


MAX_XML_DEPTH = 100  # real webMethods files nest a few dozen levels at most
MAX_XML_ELEMENTS = 3_000_000


class _TooComplex(Exception):
    pass


class _LimitedBuilder(ET.TreeBuilder):
    """TreeBuilder that refuses absurdly deep or large documents (a 10 MB chain of nested elements needs
    more than 1 GB of memory otherwise)."""

    def __init__(self) -> None:
        super().__init__()
        self._depth = 0
        self._count = 0

    def start(self, tag, attrs):
        self._depth += 1
        self._count += 1
        if self._depth > MAX_XML_DEPTH:
            raise _TooComplex(f"XML nested deeper than {MAX_XML_DEPTH} levels, not parsed")
        if self._count > MAX_XML_ELEMENTS:
            raise _TooComplex(f"XML with more than {MAX_XML_ELEMENTS} elements, not parsed")
        return super().start(tag, attrs)

    def end(self, tag):
        self._depth -= 1
        return super().end(tag)


def _parse_loaded(data: bytes, digest: str, name: str) -> _Loaded:
    if _has_dtd(data):  # no DTD / entity expansion (XXE, billion laughs) in anything we parse
        return _Loaded(digest=digest, error=f"{name}: DOCTYPE/ENTITY declarations are not accepted")
    try:
        parser = ET.XMLParser(target=_LimitedBuilder())
        parser.feed(data)
        return _Loaded(root=parser.close(), digest=digest)
    except _TooComplex as exc:
        return _Loaded(digest=digest, error=f"{name}: {exc}")
    except ET.ParseError as exc:
        return _Loaded(digest=digest, error=f"{name}: not well-formed XML ({exc})")


def _read_xml(path: Path) -> ET.Element:
    ld = _load_xml(str(path), path.name, None, ReadStats())
    if ld.error is not None:
        raise FolderParseError(ld.error)
    assert ld.root is not None
    return ld.root


def _top_values(root: ET.Element) -> dict[str, str | None]:
    """Direct ``<value name=..>`` / ``<null name=..>`` children of a ``<Values>`` element."""
    out: dict[str, str | None] = {}
    for child in root:
        name = child.get("name")
        if name is None:
            continue
        if child.tag == "value":
            out[name] = (child.text or "").strip()
        elif child.tag == "null":
            out[name] = None
    return out


def _yes_no(v: str | None) -> bool | None:
    if v is None:
        return None
    low = v.strip().lower()
    return True if low in ("yes", "true") else False if low in ("no", "false") else None


def _is_qualified(s: str) -> bool:
    return bool(s) and ":" in s and not s.startswith(":") and not s.endswith(":") and " " not in s


# Shown on non-flow services when the code search is off. Cleared again by a code scan (see scan_service).
NOT_ANALYSED = (
    "service type '{svc_type}': calls made from inside its code are not analysed "
    "(only references in its signature are known)"
)
JAVA_SOURCE_MISSING = (
    "Java source file not found for this service (expected under code/source/, in a file named after its "
    "folder), so calls made from its code are unknown"
)
JAVA_MISSING_MARK = "Java source file not found"
NOT_ANALYSED_PREFIX = "service type '"
NOT_ANALYSED_MARK = "calls made from inside its code are not analysed"
LEGACY_TEXT_ONLY_MARK = "searched as text only"


class FolderInventorySource:
    evidence_source = "local_folder"
    discovery_method = "static"  # dependencies are read from files, not reported by a server

    def __init__(self, root: str | Path, analyze_code: bool = False):
        self.root = Path(root)
        self.analyze_code = analyze_code  # set once, before packages are read
        # Packages a code scan already searched (their inferred dependencies are kept): a plain scan must not
        # claim their code is "not analysed". Set once by the scan manager, before packages are read.
        # package -> its Java services whose source was NOT found at that scan (their note must stay).
        self.code_searched: dict[str, frozenset[str]] = {}
        # Shared between worker threads / tasks: everything mutable below is guarded by ``_lock``;
        # ``_pkg_dirs`` is replaced wholesale by the listing and never mutated afterwards.
        self._lock = threading.Lock()
        self._pkg_dirs: dict[str, Path] = {}
        self._warnings: list[str] = []  # listing-level problems (e.g. unreadable manifest)
        self._pkg_warnings: dict[str, list[str]] = {}  # per package, so parallel scans never mix them up
        self._stats = ReadStats()
        self._workers = 1
        self._executor: ThreadPoolExecutor | None = None
        self.stop_event: threading.Event | None = None  # set by the scan engine on cancel

    async def __aenter__(self) -> FolderInventorySource:
        return self

    async def __aexit__(self, *exc: object) -> None:
        with self._lock:
            ex, self._executor = self._executor, None
        if ex is not None:
            ex.shutdown(wait=False, cancel_futures=True)

    def set_concurrency(self, n: int) -> None:
        """Size of the dedicated reader thread pool (kept apart from the default pool used for DB work)."""
        self._workers = max(1, int(n))

    def package_dir(self, package: str) -> Path | None:
        return self._pkg_dirs.get(package)

    def drain_warnings(self) -> list[str]:
        """Everything not drained yet: listing-level warnings, then per-package ones."""
        with self._lock:
            w, self._warnings = self._warnings, []
            for pkg_w in self._pkg_warnings.values():
                w.extend(pkg_w)
            self._pkg_warnings = {}
        return w

    def drain_package_warnings(self, package: str) -> list[str]:
        """Warnings found while reading ``package`` only (safe with several packages in flight)."""
        with self._lock:
            return self._pkg_warnings.pop(package, [])

    def stats(self) -> ReadStats:
        with self._lock:
            return ReadStats(self._stats.files_opened, self._stats.bytes_read)

    # ------------------------------------------------------------------ packages
    def _discover(self) -> dict[str, Path]:
        root = self.root
        if not root.is_dir():
            raise SourceError(f"folder does not exist or is not a directory: {root}", retryable=False)
        found: dict[str, Path] = {}
        if (root / MANIFEST).is_file():  # the folder IS one package
            found[root.name] = root
            return found
        try:
            children = sorted(p for p in root.iterdir() if p.is_dir() and not p.is_symlink())
        except OSError as exc:
            raise SourceError(f"cannot read folder: {type(exc).__name__}", retryable=False) from None
        for p in children:
            if (p / MANIFEST).is_file():
                found[p.name] = p
        if not found:
            raise SourceError(
                f"no packages found under {root}: expected sub-folders that each contain a '{MANIFEST}' "
                "(point at the 'Packages' folder, or at one package)",
                retryable=False,
            )
        return found

    async def list_packages(self) -> list[PackageInfo]:
        self._pkg_dirs = await asyncio.to_thread(self._discover)
        return [await asyncio.to_thread(self._package_info, n, d) for n, d in self._pkg_dirs.items()]

    def _package_info(self, name: str, pkg_dir: Path) -> PackageInfo:
        try:
            vals = _top_values(_read_xml(pkg_dir / MANIFEST))
        except FolderParseError as exc:
            with self._lock:
                self._warnings.append(f"{name}: {exc}")
            return PackageInfo(name, None, None, None, {"manifest_error": str(exc)})
        return PackageInfo(name, vals.get("version") or None, _yes_no(vals.get("enabled")), None, vals)

    async def list_asset_types(self) -> list[str]:
        return []  # types are discovered while reading the assets

    # ------------------------------------------------------------------ assets
    async def list_package_assets(
        self, package: str, known_unchanged: frozenset[AssetKey] = frozenset()
    ) -> list[RawAsset]:
        if not self._pkg_dirs:
            found = await asyncio.to_thread(self._discover)
            with self._lock:
                if not self._pkg_dirs:
                    self._pkg_dirs = found
        pkg_dir = self._pkg_dirs.get(package)
        if pkg_dir is None:
            raise SourceError(f"package {package!r} is not in the folder", retryable=False)
        with self._lock:
            if self._executor is None:
                self._executor = ThreadPoolExecutor(self._workers, thread_name_prefix="wm-read")
            ex = self._executor
        assets, warnings = await asyncio.get_running_loop().run_in_executor(
            ex, self._scan_package, package, pkg_dir
        )
        if warnings:
            with self._lock:
                self._pkg_warnings.setdefault(package, []).extend(warnings)
        return assets

    async def get_checksums(self, package: str) -> dict[AssetKey, str] | None:
        return None  # the scanner hashes the extracted content itself

    async def list_adapter_assets(self, package: str) -> list[RawAsset]:
        return []  # adapter nodes are ordinary assets in ns/ and are read by list_package_assets

    def _scan_package(self, package: str, pkg_dir: Path) -> tuple[list[RawAsset], list[str]]:
        stats = ReadStats()  # local to this call: merged into the shared counters once, under the lock
        try:
            return self._scan_package_files(package, pkg_dir, stats)
        finally:
            with self._lock:
                self._stats.files_opened += stats.files_opened
                self._stats.bytes_read += stats.bytes_read

    def _scan_package_files(
        self, package: str, pkg_dir: Path, stats: ReadStats
    ) -> tuple[list[RawAsset], list[str]]:
        ns_root = pkg_dir / "ns"
        searched = self.analyze_code or package in self.code_searched
        missing = self.code_searched.get(package, frozenset())
        warnings: list[str] = []
        assets: list[RawAsset] = []
        if ns_root.is_symlink():
            raise SourceError(f"{package}: 'ns' is a symbolic link; links are not followed", retryable=False)
        if not ns_root.is_dir():
            return assets, [f"{package}: no 'ns' directory (package without assets?)"]
        walk_errors: list[str] = []

        def on_error(exc: OSError) -> None:
            walk_errors.append(f"{exc.filename or '?'}: {type(exc).__name__}")

        for parts, files in _walk_assets(str(ns_root), on_error, self.stop_event):
            qn = asset_qualified_name(parts)
            assets.append(
                self._read_asset(qn, files.get(FLOW_FILE), files[NODE_FILE], parts, stats, searched, missing)
            )
        if walk_errors:
            # An incomplete listing must never look complete: fail the package (the scan becomes
            # partial and nothing is marked removed).
            extra = f" (+{len(walk_errors) - 3} more)" if len(walk_errors) > 3 else ""
            shown = "; ".join(walk_errors[:3]) + extra
            raise SourceError(f"{package}: could not read part of the folder: {shown}", retryable=False)
        return assets, warnings

    def _read_asset(
        self, qn: str, flow_entry: os.DirEntry[str] | None, node_entry: os.DirEntry[str],
        parts: tuple[str, ...], stats: ReadStats, searched: bool = False,
        missing: frozenset[str] = frozenset(),
    ) -> RawAsset:
        ra = RawAsset(qualified_name=qn)
        node_ld = _load_xml(node_entry.path, NODE_FILE, _entry_is_symlink(node_entry), stats)
        digests = {"node_ndf_sha256": node_ld.digest}
        if node_ld.error is not None or node_ld.root is None:
            ra.extraction_status, ra.extraction_error = "error", node_ld.error
            ra.raw = {"files": digests}
            return ra
        node = node_ld.root
        vals = _top_values(node)
        svc_type = vals.get("svc_type") or None
        ra.asset_type = svc_type or vals.get("node_type") or None
        ra.subtype = vals.get("svc_subtype") or vals.get("node_subtype") or None
        pub = _yes_no(vals.get("is_public"))
        ra.visibility = None if pub is None else ("public" if pub else "private")
        ra.display_name = parts[-1]
        ra.description = vals.get("node_comment") or None
        ra.raw = {
            "node": sanitize_node_values({k: v for k, v in vals.items() if v is not None}),
            "files": digests,
        }
        seen: set[tuple[str, str]] = set()
        problems: list[str] = []

        def add(name: str, rel: str) -> None:
            if name and name != qn and (name, rel) not in seen:
                seen.add((name, rel))
                ra.references.append(RawEntry(name, None, None, rel))

        for rec in _iter_values(node, "rec_ref"):
            add(rec, "uses_document")
        # circuit breaker fallback service (null in the sample seen; the format when set is UNVERIFIED,
        # so it is only taken when it looks like a qualified service name)
        for svc in _iter_values(node, "serviceToInvoke"):
            if _is_qualified(svc):
                add(svc, "invokes")

        if flow_entry is not None:
            flow_ld = _load_xml(flow_entry.path, FLOW_FILE, _entry_is_symlink(flow_entry), stats)
            digests["flow_xml_sha256"] = flow_ld.digest
            if flow_ld.error is not None or flow_ld.root is None:
                problems.append(str(flow_ld.error))
                ra.extraction_status = "partial"
                ra.extraction_error = flow_ld.error
            else:
                flow = flow_ld.root
                for el in flow.iter():
                    for attr in SERVICE_ATTRS:
                        v = el.get(attr)
                        if v and _is_qualified(v):
                            add(v.strip(), "invokes")
                for rec in _iter_values(flow, "rec_ref"):
                    add(rec, "uses_document")
        elif svc_type == "flow":
            problems.append("flow.xml is missing, so the calls made by this flow service are unknown")
        if svc_type and svc_type != "flow" and not searched:
            problems.append(NOT_ANALYSED.format(svc_type=svc_type))  # with code analysis on it IS searched
        elif svc_type and qn in missing:
            problems.append(JAVA_SOURCE_MISSING)  # searched, but this service has no readable Java source
        if problems:
            ra.references_error = "; ".join(problems)
        # dependents are not stored in files: they are derived from other assets' references
        return ra


def asset_qualified_name(parts: tuple[str, ...] | list[str]) -> str:
    """Asset directory parts below ``ns`` -> qualified name (``a/b/svc`` -> ``a.b:svc``; one part: as is)."""
    return (".".join(parts[:-1]) + ":" if len(parts) > 1 else "") + parts[-1]


def _entry_is_symlink(entry: os.DirEntry[str]) -> bool | None:
    try:
        return entry.is_symlink()  # answered from the directory listing: no extra system call
    except OSError:
        return None  # let _load_xml ask the file system


def _walk_assets(
    ns_root: str, on_error: Any, stop: threading.Event | None
) -> Iterator[tuple[tuple[str, ...], dict[str, os.DirEntry[str]]]]:
    """Yield ``(path parts below ns, {file name: DirEntry})`` for every directory holding a ``node.ndf``.

    Same traversal as ``os.walk(ns_root, followlinks=False, onerror=on_error)`` with sorted sub-folders
    (pre-order), but keeps the ``DirEntry`` objects so symlink/type answers cost no further system calls.
    A symlink to a directory counts as a directory (``is_dir`` follows links) and is never descended into.
    """
    stack: list[tuple[tuple[str, ...], str]] = [((), ns_root)]
    while stack:
        parts, dpath = stack.pop()
        if stop is not None and stop.is_set():
            raise ScanStopped("scan cancelled")
        try:
            with os.scandir(dpath) as it:
                entries = list(it)
        except OSError as exc:
            on_error(exc)
            continue
        files: dict[str, os.DirEntry[str]] = {}
        dirs: list[os.DirEntry[str]] = []
        for e in entries:
            try:
                is_dir = e.is_dir()
            except OSError:
                is_dir = False
            if is_dir:
                dirs.append(e)
            else:
                files[e.name] = e
        if parts and NODE_FILE in files:
            yield parts, files
        dirs.sort(key=lambda e: e.name)
        for e in reversed(dirs):
            try:
                link = e.is_symlink()
            except OSError:
                link = False
            if not link:
                stack.append((parts + (e.name,), e.path))


def _iter_values(root: ET.Element, name: str):
    for el in root.iter("value"):
        if el.get("name") == name and el.text and el.text.strip():
            yield el.text.strip()


# ---------------------------------------------------------------------- survey (structure only)
def survey(root: str | Path, max_files: int = 200_000) -> dict[str, Any]:
    """Structure-only summary of a folder for diagnosing format differences. Contains NO file
    names, asset names or file contents - only counts and XML element/attribute/value-name
    histograms - so it is safe to share."""
    r = Path(root)
    out: dict[str, Any] = {"root_exists": r.is_dir()}
    if not r.is_dir():
        return out
    known = (NODE_FILE, FLOW_FILE, FOLDER_FILE, MANIFEST)
    known_ext = {".xml", ".idf", ".ndf", ".v3", ".bak", ".java", ".class", ".jar", ".txt", ".properties",
                 ".cnf", ".json", ".xsd", ".wsdl", ".xsl", ".xslt", ".dtd", ".yaml", ".yml", ".md", ".html"}

    def tame(v: str | None) -> str:
        """Values are echoed only when they look like enum-like type names (never free text from files)."""
        if v is None or v == "":
            return "(none)"
        return v if _TYPE_VALUE_RE.fullmatch(v) else "(other)"
    files: Counter[str] = Counter()
    counts: Counter[str] = Counter()
    node_types: Counter[str] = Counter()
    node_subtypes: Counter[str] = Counter()
    svc_types: Counter[str] = Counter()
    svc_subtypes: Counter[str] = Counter()
    flow_tags: Counter[str] = Counter()
    flow_attrs: Counter[str] = Counter()
    value_names: Counter[str] = Counter()
    manifest_keys: Counter[str] = Counter()
    errors: Counter[str] = Counter()

    def visit(p: Path) -> None:
        f = p.name
        if f == MANIFEST:
            counts["packages"] += 1
            manifest_keys.update(_top_values(_read_xml(p)).keys())
        elif f == NODE_FILE:
            el = _read_xml(p)
            v = _top_values(el)
            node_types[tame(v.get("node_type"))] += 1
            node_subtypes[tame(v.get("node_subtype"))] += 1
            if "svc_type" in v:
                svc_types[tame(v["svc_type"])] += 1
                svc_subtypes[tame(v.get("svc_subtype"))] += 1
            value_names.update(tame(x.get("name")) for x in el.iter("value") if x.get("name"))
            counts["node_ndf_rec_ref"] += sum(1 for _ in _iter_values(el, "rec_ref"))
        elif f == FLOW_FILE:
            el = _read_xml(p)
            for x in el.iter():
                flow_tags[x.tag] += 1
                flow_attrs.update(f"{x.tag}@{a}" for a in x.attrib)
            counts["flow_rec_ref"] += sum(1 for _ in _iter_values(el, "rec_ref"))
            counts["flow_service_attr"] += sum(1 for x in el.iter() if x.get("SERVICE"))

    total = 0
    for dirpath, _dirnames, filenames in os.walk(r, followlinks=False):
        for f in filenames:
            total += 1
            if total > max_files:
                out["truncated_at_files"] = max_files
                break
            ext = os.path.splitext(f)[1].lower()
            if f in known:
                label = f
            elif not ext:
                label = "(no extension)"
            else:
                label = "*" + ext if ext in known_ext else "(other)"
            files[label] += 1
            try:
                visit(Path(dirpath) / f)
            except FolderParseError as exc:
                errors[str(exc).split(":", 1)[-1].strip()[:60]] += 1
        else:
            continue
        break
    counts["files"] = min(total, max_files)
    out.update(
        counts=dict(counts), file_names=dict(files.most_common(30)), manifest_keys=dict(manifest_keys),
        node_types=dict(node_types.most_common(40)), node_subtypes=dict(node_subtypes.most_common(20)),
        svc_types=dict(svc_types.most_common(40)), svc_subtypes=dict(svc_subtypes.most_common(20)),
        flow_elements=dict(flow_tags.most_common(60)),
        flow_element_attributes=dict(flow_attrs.most_common(80)),
        node_value_names=dict(value_names.most_common(80)), parse_errors=dict(errors.most_common(10)),
    )
    return out
