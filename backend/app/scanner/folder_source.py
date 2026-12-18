"""Inventory source that reads a COPY of an Integration Server ``packages`` folder (read-only).

Nothing here talks to a server and nothing is ever written to the folder.

File formats below were taken from real files of an IS 11.1 package repository (samples supplied by
the user); anything not seen in those samples is marked ``UNVERIFIED`` and is surfaced to the user
(``references_error`` / warnings) instead of being guessed:

* ``<package>/manifest.v3``  - ``<Values version="2.0">`` XML: ``enabled`` (yes/no), ``version``,
  ``system_package``, startup/shutdown services, ``requires``, ``listACL``.
* ``<package>/ns/<a>/<b>/<name>/node.ndf`` - one directory per ASSET. Qualified name =
  folders joined with ``.`` + ``:`` + asset directory name (``ns/nlb/api/pub/apiTemplate`` ->
  ``nlb.api.pub:apiTemplate``; matches ``INVOKE SERVICE="nlb.utils2.serviceJournal:storeServiceJournal"``).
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
import hashlib
import os
import re
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from typing import Any

from app.scanner.inventory_source import (
    AssetKey,
    PackageInfo,
    RawAsset,
    RawEntry,
    SourceError,
)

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


def _read_xml(path: Path) -> ET.Element:
    if path.is_symlink():  # never follow links out of the package (could read arbitrary files)
        raise FolderParseError(f"{path.name}: symbolic links are not followed")
    try:
        if path.stat().st_size > MAX_FILE_BYTES:
            mb = MAX_FILE_BYTES // (1024 * 1024)
            raise FolderParseError(f"{path.name}: file larger than {mb} MB, skipped")
        data = path.read_bytes()
    except OSError as exc:
        raise FolderParseError(f"{path.name}: cannot read ({type(exc).__name__})") from None
    if _has_dtd(data):  # no DTD / entity expansion (XXE, billion laughs) in anything we parse
        raise FolderParseError(f"{path.name}: DOCTYPE/ENTITY declarations are not accepted")
    try:
        return ET.fromstring(data)
    except ET.ParseError as exc:
        raise FolderParseError(f"{path.name}: not well-formed XML ({exc})") from None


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


def _file_digest(path: Path) -> str | None:
    if path.is_symlink():
        return None
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def _is_qualified(s: str) -> bool:
    return bool(s) and ":" in s and not s.startswith(":") and not s.endswith(":") and " " not in s


# Shown on non-flow services when the code search is off. Cleared again by a code scan (see scan_service).
NOT_ANALYSED = (
    "service type '{svc_type}': calls made from inside its code are not analysed "
    "(only references in its signature are known)"
)
NOT_ANALYSED_PREFIX = "service type '"
NOT_ANALYSED_MARK = "calls made from inside its code are not analysed"
LEGACY_TEXT_ONLY_MARK = "searched as text only"


class FolderInventorySource:
    evidence_source = "local_folder"
    discovery_method = "static"  # dependencies are read from files, not reported by a server

    def __init__(self, root: str | Path, analyze_code: bool = False):
        self.root = Path(root)
        self.analyze_code = analyze_code
        self._pkg_dirs: dict[str, Path] = {}
        self._warnings: list[str] = []

    async def __aenter__(self) -> FolderInventorySource:
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    def package_dir(self, package: str) -> Path | None:
        return self._pkg_dirs.get(package)

    def drain_warnings(self) -> list[str]:
        w, self._warnings = self._warnings, []
        return w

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
            self._pkg_dirs = await asyncio.to_thread(self._discover)
        pkg_dir = self._pkg_dirs.get(package)
        if pkg_dir is None:
            raise SourceError(f"package {package!r} is not in the folder", retryable=False)
        assets, warnings = await asyncio.to_thread(self._scan_package, package, pkg_dir)
        self._warnings.extend(warnings)
        return assets

    async def get_checksums(self, package: str) -> dict[AssetKey, str] | None:
        return None  # the scanner hashes the extracted content itself

    async def list_adapter_assets(self, package: str) -> list[RawAsset]:
        return []  # adapter nodes are ordinary assets in ns/ and are read by list_package_assets

    def _scan_package(self, package: str, pkg_dir: Path) -> tuple[list[RawAsset], list[str]]:
        ns_root = pkg_dir / "ns"
        warnings: list[str] = []
        assets: list[RawAsset] = []
        if ns_root.is_symlink():
            raise SourceError(f"{package}: 'ns' is a symbolic link; links are not followed", retryable=False)
        if not ns_root.is_dir():
            return assets, [f"{package}: no 'ns' directory (package without assets?)"]
        walk_errors: list[str] = []

        def on_error(exc: OSError) -> None:
            walk_errors.append(f"{exc.filename or '?'}: {type(exc).__name__}")

        for dirpath, dirnames, filenames in os.walk(ns_root, followlinks=False, onerror=on_error):
            dirnames.sort()
            if NODE_FILE not in filenames:
                continue  # a folder (node.idf) or an empty directory
            d = Path(dirpath)
            parts = d.relative_to(ns_root).parts
            if not parts:
                continue
            qn = (".".join(parts[:-1]) + ":" if len(parts) > 1 else "") + parts[-1]
            assets.append(self._read_asset(qn, d, FLOW_FILE in filenames, parts))
        if walk_errors:
            # An incomplete listing must never look complete: fail the package (the scan becomes
            # partial and nothing is marked removed).
            extra = f" (+{len(walk_errors) - 3} more)" if len(walk_errors) > 3 else ""
            shown = "; ".join(walk_errors[:3]) + extra
            raise SourceError(f"{package}: could not read part of the folder: {shown}", retryable=False)
        return assets, warnings

    def _read_asset(self, qn: str, d: Path, has_flow: bool, parts: tuple[str, ...]) -> RawAsset:
        ra = RawAsset(qualified_name=qn)
        digests = {"node_ndf_sha256": _file_digest(d / NODE_FILE)}
        try:
            node = _read_xml(d / NODE_FILE)
        except FolderParseError as exc:
            ra.extraction_status, ra.extraction_error = "error", str(exc)
            ra.raw = {"files": digests}
            return ra
        vals = _top_values(node)
        svc_type = vals.get("svc_type") or None
        ra.asset_type = svc_type or vals.get("node_type") or None
        ra.subtype = vals.get("svc_subtype") or vals.get("node_subtype") or None
        pub = _yes_no(vals.get("is_public"))
        ra.visibility = None if pub is None else ("public" if pub else "private")
        ra.display_name = parts[-1]
        ra.description = vals.get("node_comment") or None
        ra.raw = {
            "node": {k: v for k, v in vals.items() if v is not None},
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

        if has_flow:
            digests["flow_xml_sha256"] = _file_digest(d / FLOW_FILE)
            try:
                flow = _read_xml(d / FLOW_FILE)
                for el in flow.iter():
                    for attr in SERVICE_ATTRS:
                        v = el.get(attr)
                        if v and _is_qualified(v):
                            add(v.strip(), "invokes")
                for rec in _iter_values(flow, "rec_ref"):
                    add(rec, "uses_document")
            except FolderParseError as exc:
                problems.append(str(exc))
                ra.extraction_status = "partial"
                ra.extraction_error = str(exc)
        elif svc_type == "flow":
            problems.append("flow.xml is missing, so the calls made by this flow service are unknown")
        if svc_type and svc_type != "flow" and not self.analyze_code:
            problems.append(NOT_ANALYSED.format(svc_type=svc_type))  # with code analysis on it IS searched
        if problems:
            ra.references_error = "; ".join(problems)
        # dependents are not stored in files: they are derived from other assets' references
        return ra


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
