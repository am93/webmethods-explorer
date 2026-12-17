"""Checksum helpers: skip assets whose checksum did not change."""
# ruff: noqa: E501
from __future__ import annotations

import hashlib
import json

from app.scanner.inventory_source import AssetKey, RawAsset


def local_checksum(ra: RawAsset) -> str:
    """Deterministic content hash used when the server reports no checksum."""
    payload = {
        "raw": ra.raw, "subtype": ra.subtype, "display_name": ra.display_name,
        "description": ra.description, "visibility": ra.visibility, "deprecated": ra.deprecated,
        "version": ra.version, "tags": ra.tags,
        "last_modified_at": ra.last_modified_at.isoformat() if ra.last_modified_at else None,
        "references": sorted((e.qualified_name, e.asset_type, e.package, e.relationship_type) for e in ra.references),
        "dependents": sorted((e.qualified_name, e.asset_type, e.package, e.relationship_type) for e in ra.dependents),
        "references_error": ra.references_error, "dependents_error": ra.dependents_error,
    }  # fmt: skip
    blob = json.dumps(payload, sort_keys=True, default=str, ensure_ascii=False)
    return "sha256:" + hashlib.sha256(blob.encode()).hexdigest()


def known_unchanged(
    db_checksums: dict[AssetKey, str], reported: dict[AssetKey, str] | None
) -> frozenset[AssetKey]:
    """Keys whose server-reported checksum equals the stored server checksum.

    ``db_checksums`` must contain only clean assets with a server-origin checksum.
    """
    if not reported:
        return frozenset()
    return frozenset(k for k, c in reported.items() if db_checksums.get(k) == c)
