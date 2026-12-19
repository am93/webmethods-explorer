"""The folder source reads every file ONCE; digests, checksums and errors must equal the old two-read code."""
from __future__ import annotations

import hashlib
import os
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest
from test_folder_source import flow_node, flow_xml, w

from app.scanner import folder_source as fs
from app.scanner.asset_scanner import prepare_asset
from app.scanner.folder_source import (
    FLOW_FILE,
    NODE_FILE,
    NOT_ANALYSED,
    SERVICE_ATTRS,
    FolderInventorySource,
    FolderParseError,
    RawEntry,
    ReadStats,
    _has_dtd,
    _is_qualified,
    _iter_values,
    _load_xml,
    _top_values,
    _yes_no,
)
from app.scanner.inventory_source import RawAsset

# ----------------------------------------------------------------- the OLD implementation, verbatim


def old_read_xml(path: Path) -> ET.Element:
    if path.is_symlink():
        raise FolderParseError(f"{path.name}: symbolic links are not followed")
    try:
        if path.stat().st_size > fs.MAX_FILE_BYTES:
            mb = fs.MAX_FILE_BYTES // (1024 * 1024)
            raise FolderParseError(f"{path.name}: file larger than {mb} MB, skipped")
        data = path.read_bytes()
    except OSError as exc:
        raise FolderParseError(f"{path.name}: cannot read ({type(exc).__name__})") from None
    if _has_dtd(data):
        raise FolderParseError(f"{path.name}: DOCTYPE/ENTITY declarations are not accepted")
    try:
        return ET.fromstring(data)
    except ET.ParseError as exc:
        raise FolderParseError(f"{path.name}: not well-formed XML ({exc})") from None


def old_file_digest(path: Path) -> str | None:
    if path.is_symlink():
        return None
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def old_read_asset(analyze_code: bool, qn: str, d: Path, has_flow: bool, parts: tuple[str, ...]) -> RawAsset:
    ra = RawAsset(qualified_name=qn)
    digests = {"node_ndf_sha256": old_file_digest(d / NODE_FILE)}
    try:
        node = old_read_xml(d / NODE_FILE)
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
    ra.raw = {"node": {k: v for k, v in vals.items() if v is not None}, "files": digests}
    seen: set[tuple[str, str]] = set()
    problems: list[str] = []

    def add(name: str, rel: str) -> None:
        if name and name != qn and (name, rel) not in seen:
            seen.add((name, rel))
            ra.references.append(RawEntry(name, None, None, rel))

    for rec in _iter_values(node, "rec_ref"):
        add(rec, "uses_document")
    for svc in _iter_values(node, "serviceToInvoke"):
        if _is_qualified(svc):
            add(svc, "invokes")
    if has_flow:
        digests["flow_xml_sha256"] = old_file_digest(d / FLOW_FILE)
        try:
            flow = old_read_xml(d / FLOW_FILE)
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
    if svc_type and svc_type != "flow" and not analyze_code:
        problems.append(NOT_ANALYSED.format(svc_type=svc_type))
    if problems:
        ra.references_error = "; ".join(problems)
    return ra


def old_scan(analyze_code: bool, pkg_dir: Path) -> tuple[list[RawAsset], list[str]]:
    ns_root = pkg_dir / "ns"
    out: list[RawAsset] = []
    for dirpath, dirnames, filenames in os.walk(ns_root, followlinks=False):
        dirnames.sort()
        if NODE_FILE not in filenames:
            continue
        d = Path(dirpath)
        parts = d.relative_to(ns_root).parts
        if not parts:
            continue
        qn = (".".join(parts[:-1]) + ":" if len(parts) > 1 else "") + parts[-1]
        out.append(old_read_asset(analyze_code, qn, d, FLOW_FILE in filenames, parts))
    return out, []


# ----------------------------------------------------------------- the cases


def _raw(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def build_cases(root: Path, monkeypatch) -> None:
    ns = root / "ns"
    w(ns / "ok/a/node.ndf", flow_node(rec_ref="x.y:Doc"))
    w(ns / "ok/a/flow.xml", flow_xml("p.q:one", "p.q:two"))
    w(ns / "ok/b/node.ndf", flow_node())  # flow service without flow.xml
    w(ns / "ok/java/node.ndf", '<Values version="2.0"><value name="svc_type">java</value></Values>')
    w(ns / "ok/rec/node.ndf", '<Values version="2.0"><value name="node_type">record</value></Values>')
    w(ns / "bad/malformed/node.ndf", "<Values><value name='x'>")
    w(ns / "bad/badflow/node.ndf", flow_node())
    _raw(ns / "bad/badflow/flow.xml", b"<FLOW><oops></FLOW>")
    _raw(ns / "bad/dtd/node.ndf", b'<!DOCTYPE x [<!ENTITY e "v">]><Values version="2.0"/>')
    w(ns / "bad/dtdflow/node.ndf", flow_node())
    _raw(ns / "bad/dtdflow/flow.xml", b'<?xml version="1.0"?><!DOCTYPE f><FLOW/>')
    xml16 = '<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE x><Values/>'
    _raw(ns / "bad/utf16/node.ndf", xml16.encode("utf-16"))
    _raw(ns / "bad/utf32/node.ndf", xml16.encode("utf-32"))
    _raw(ns / "ok/crlf/node.ndf", b'<?xml version="1.0"?>\r\n<Values version="2.0">\r\n<value name="svc_type">flow</value>\r\n'
         b'<value name="x">a\x1ab</value></Values>\r\n')
    _raw(ns / "ok/utf8bom/node.ndf", b'\xef\xbb\xbf<?xml version="1.0"?><Values version="2.0"/>')
    _raw(ns / "ok/empty/node.ndf", b"")
    _raw(ns / "ok/withbak/node.ndf", flow_node().encode())
    _raw(ns / "ok/withbak/node.ndf.bak", b"<broken")
    _raw(ns / "ok/withbak/flow.xml.bak", b"<broken")
    w(ns / "bigflow/node.ndf", flow_node())
    _raw(ns / "bigflow/flow.xml", b"<FLOW>" + b" " * 3000 + b"</FLOW>")  # over the (patched) cap
    _raw(ns / "bignode/node.ndf", b"<Values>" + b" " * 3000 + b"</Values>")
    (ns / "folderonly").mkdir(parents=True)
    w(ns / "folderonly/node.idf", '<Values version="2.0"><value name="node_type">interface</value></Values>')
    (ns / "nodedir/node.ndf").mkdir(parents=True)  # a directory called node.ndf is not an asset
    w(ns / "nested/outer/node.ndf", flow_node())
    w(ns / "nested/outer/inner/node.ndf", flow_node())  # asset inside an asset directory
    w(ns / "node.ndf", flow_node())  # directly in ns/: not an asset
    monkeypatch.setattr(fs, "MAX_FILE_BYTES", 2000)  # both implementations read the module constant
    if sys.platform != "win32":
        outside = root.parent / "outside"
        w(outside / "secret.xml", flow_node())
        (ns / "link/node").mkdir(parents=True)
        os.symlink(outside / "secret.xml", ns / "link/node/node.ndf")  # symlinked node file
        w(ns / "link/flow/node.ndf", flow_node())
        os.symlink(outside / "secret.xml", ns / "link/flow/flow.xml")  # symlinked flow file
        (ns / "link/broken").mkdir(parents=True)
        os.symlink(root.parent / "nowhere", ns / "link/broken/node.ndf")  # dangling link
        os.symlink(outside, ns / "link/dirlink")  # link to a directory: listed, never entered
        (ns / "link/dirnamed").mkdir(parents=True)
        os.symlink(outside, ns / "link/dirnamed/node.ndf")  # link to a DIRECTORY called node.ndf
        if os.geteuid() != 0:
            w(ns / "perm/node/node.ndf", flow_node())
            (ns / "perm/node/node.ndf").chmod(0)
            w(ns / "perm/flow/node.ndf", flow_node())
            w(ns / "perm/flow/flow.xml", flow_xml())
            (ns / "perm/flow/flow.xml").chmod(0)


def _view(ra: RawAsset):
    ra = prepare_asset(ra, "pkg")
    return (ra.qualified_name, ra.asset_type, ra.subtype, ra.visibility, ra.display_name, ra.description,
            ra.checksum, ra.source, ra.raw, ra.extraction_status, ra.extraction_error, ra.references_error,
            [(e.qualified_name, e.asset_type, e.package, e.relationship_type) for e in ra.references])


@pytest.mark.parametrize("analyze_code", [False, True])
def test_single_read_gives_identical_assets_checksums_and_errors(tmp_path, monkeypatch, analyze_code):
    pkg = tmp_path / "pkg"
    build_cases(pkg, monkeypatch)
    try:
        old, _ = old_scan(analyze_code, pkg)
        new, _ = FolderInventorySource(pkg, analyze_code=analyze_code)._scan_package("pkg", pkg)
    finally:
        for p in (pkg / "ns").rglob("*"):
            if not p.is_symlink():
                p.chmod(0o755 if p.is_dir() else 0o644)
    assert [a.qualified_name for a in new] == [a.qualified_name for a in old]  # same walk, same order
    assert len(new) > 15
    for o, n in zip(old, new, strict=True):
        assert _view(n) == _view(o), o.qualified_name
    by = {a.qualified_name: a for a in new}
    assert "bad:dtd" in by and "DOCTYPE/ENTITY" in by["bad:dtd"].extraction_error
    assert "bad:utf16" in by and "DOCTYPE/ENTITY" in by["bad:utf16"].extraction_error
    assert "bad:utf32" in by and "DOCTYPE/ENTITY" in by["bad:utf32"].extraction_error
    assert "larger than" in by["bignode"].extraction_error
    assert by["bigflow"].extraction_status == "partial" and "larger than" in by["bigflow"].extraction_error
    assert "folderonly" not in "".join(by) and "nodedir" not in "".join(by) and "ok:withbak" in by
    if sys.platform != "win32":
        assert "symbolic links are not followed" in by["link:node"].extraction_error
        assert by["link:node"].raw["files"]["node_ndf_sha256"] is None
        assert "symbolic links" in by["link:flow"].extraction_error
        assert by["link:flow"].raw["files"]["flow_xml_sha256"] is None
        assert "link:broken" in by and "link:dirnamed" not in by
        if os.geteuid() != 0:
            assert "cannot read (PermissionError)" in by["perm:node"].extraction_error
            assert by["perm:flow"].extraction_status == "partial"


def test_digest_is_plain_sha256_of_the_file_bytes_and_read_once(tmp_path):
    data = b'<?xml version="1.0"?>\r\n<Values version="2.0">\x1a\r\n</Values>\r\n'  # CRLF and Ctrl-Z survive
    p = tmp_path / "f.xml"
    p.write_bytes(data)
    stats = ReadStats()
    ld = _load_xml(str(p), "f.xml", False, stats)
    assert ld.digest == hashlib.sha256(data).hexdigest() == old_file_digest(p)
    assert stats.files_opened == 1 and stats.bytes_read == len(data)
    big = tmp_path / "big.bin"
    big.write_bytes(os.urandom(300_000))
    fs_max = fs.MAX_FILE_BYTES
    fs.MAX_FILE_BYTES = 1000
    try:
        ld = _load_xml(str(big), "big.bin", None, ReadStats())
    finally:
        fs.MAX_FILE_BYTES = fs_max
    assert ld.root is None and "larger than" in ld.error
    assert ld.digest == hashlib.sha256(big.read_bytes()).hexdigest() == old_file_digest(big)


def test_each_asset_file_is_opened_exactly_once(tmp_path):
    pkg = tmp_path / "pkg"
    w(pkg / "ns/a/b/node.ndf", flow_node())
    w(pkg / "ns/a/b/flow.xml", flow_xml("x:y"))
    w(pkg / "ns/a/c/node.ndf", flow_node())
    src = FolderInventorySource(pkg)
    src._scan_package("pkg", pkg)
    assert src.stats().files_opened == 3  # was 6 (digest + parse) before


def test_legacy_read_xml_wrapper_keeps_messages(tmp_path):
    p = tmp_path / "x.xml"
    p.write_text("<a>", encoding="utf-8")
    with pytest.raises(FolderParseError, match=r"x\.xml: not well-formed XML"):
        fs._read_xml(p)
    with pytest.raises(FolderParseError, match=r"nope\.xml: cannot read \(FileNotFoundError\)"):
        fs._read_xml(tmp_path / "nope.xml")
