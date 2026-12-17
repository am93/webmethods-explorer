"""Normalization of RawAsset records before persistence."""
from __future__ import annotations

from app.scanner.asset_types import normalize_asset_type
from app.scanner.checksum_scanner import local_checksum
from app.scanner.inventory_source import RawAsset


def split_qualified_name(qualified_name: str) -> tuple[str, str]:
    """``ns.folder:name`` -> (``ns.folder``, ``name``); no ``:`` -> ('', whole name)."""
    ns, sep, name = qualified_name.rpartition(":")
    return (ns, name) if sep else ("", qualified_name)


def prepare_asset(ra: RawAsset, package: str) -> RawAsset:
    """Fill package, canonicalise types and make sure a checksum exists.

    A server checksum is kept as reported (origin ``server``). Otherwise a local content
    hash is computed (origin ``local``) so change detection still works; the two origins are
    never compared with each other.
    """
    ra.package_name = package
    original_type = ra.asset_type
    ra.asset_type = normalize_asset_type(ra.asset_type)
    if ra.subtype is None and original_type and ra.asset_type != original_type:
        ra.subtype = original_type  # keep the server's exact type string (e.g. a document-type flavour)
    for e in (*ra.references, *ra.dependents):
        if e.asset_type:
            e.asset_type = normalize_asset_type(e.asset_type)
    if ra.stub:
        return ra
    src = dict(ra.source or {})
    if ra.checksum:
        src["checksum_origin"] = "server"
    elif ra.extraction_status == "error":
        src["checksum_origin"] = None
    else:
        ra.checksum = local_checksum(ra)
        src["checksum_origin"] = "local"
    ra.source = src
    return ra
