"""The ONLY place that interprets Integration Server response payloads.

!!! UNVERIFIED !!!  No live Integration Server (and no primary documentation) was available
when this was written. Every key name below is a GUESS chosen to be tolerant:

* top-level containers are looked up under several plausible names, or accepted as a bare list;
* per-item fields are looked up under several plausible spellings;
* a missing field stays ``None`` - nothing is fabricated;
* a payload that cannot be interpreted at all raises :class:`SourceParseError` (visible scan
  error) rather than yielding an empty inventory that could be mistaken for "no assets".

``referencesError`` / ``dependentsError`` are the field names mentioned in the project brief
for the package-asset service; their exact location in the payload is UNVERIFIED.

When real responses are captured, correct THIS module (and ``OPERATIONS`` in is_connector.py)
and nothing else. Add captured payloads as test fixtures next to tests/test_scan_is_parsing.py.
"""
# ruff: noqa: E501
from __future__ import annotations

from typing import Any

from app.scanner.inventory_source import (
    AssetKey,
    PackageInfo,
    RawAsset,
    RawEntry,
    SourceParseError,
)

# UNVERIFIED candidate key names ------------------------------------------------------
PACKAGE_LIST_KEYS = ("packages", "package", "items", "result", "data")
PACKAGE_NAME_KEYS = ("name", "packageName", "package", "id")
TYPE_LIST_KEYS = ("assetTypes", "assettypes", "types", "items", "result", "data")
TYPE_NAME_KEYS = ("name", "type", "assetType", "id", "key")
ASSET_LIST_KEYS = ("assets", "nodes", "items", "result", "data", "output")
# VERIFIED against a real IS 11.1 (POST /admin/package/{p}/asset): "name" is the fully qualified
# asset name (``folder.sub:name``); the other spellings are kept only for the bundled fixtures.
ASSET_NAME_KEYS = ("name", "qualifiedName", "fullName", "assetName", "id", "nsName")
ASSET_TYPE_KEYS = ("assetType", "type", "nodeType", "kind")
REFERENCE_KEYS = ("references", "refs", "referencedAssets")
DEPENDENT_KEYS = ("dependents", "dependentAssets", "usedBy")
CHECKSUM_LIST_KEYS = ("checksums", "assets", "items", "result", "data")
CHECKSUM_VALUE_KEYS = ("checksum", "hash", "crc", "value")


def _first(d: dict[str, Any], keys: tuple[str, ...]) -> Any:
    for k in keys:
        if k in d and d[k] is not None:
            return d[k]
    return None


def _container(data: Any, keys: tuple[str, ...], what: str) -> list[Any]:
    """A bare list, or a dict holding a list (or a name->object map) under a known key."""
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        v = _first(data, keys)
        if isinstance(v, list):
            return v
        if isinstance(v, dict):  # {"name": {...}} map form
            return [{"name": k, **val} if isinstance(val, dict) else {"name": k} for k, val in v.items()]
    raise SourceParseError(f"cannot interpret {what} response (UNVERIFIED shape): {type(data).__name__}")


def _opt_str(v: Any) -> str | None:
    return None if v is None else str(v)


def _opt_bool(v: Any) -> bool | None:
    if isinstance(v, bool):
        return v
    if isinstance(v, str) and v.lower() in ("true", "false"):
        return v.lower() == "true"
    return None


def parse_packages(data: Any) -> list[PackageInfo]:
    out: list[PackageInfo] = []
    for item in _container(data, PACKAGE_LIST_KEYS, "package list"):
        if isinstance(item, str):
            out.append(PackageInfo(item))
        elif isinstance(item, dict):
            name = _first(item, PACKAGE_NAME_KEYS)
            if name is None:
                raise SourceParseError("package item without a name (UNVERIFIED shape)")
            out.append(
                PackageInfo(
                    str(name),
                    _opt_str(_first(item, ("version", "packageVersion"))),
                    _opt_bool(_first(item, ("enabled", "isEnabled"))),
                    _opt_str(_first(item, ("description", "desc"))),
                    item,
                )
            )
    return out


def parse_asset_types(data: Any) -> list[str]:
    out: list[str] = []
    for item in _container(data, TYPE_LIST_KEYS, "asset type list"):
        name = item if isinstance(item, str) else _first(item, TYPE_NAME_KEYS) if isinstance(item, dict) else None
        if name is not None:
            out.append(str(name))
    return out


def _entries(v: Any) -> list[RawEntry]:
    out: list[RawEntry] = []
    if not isinstance(v, list):
        return out
    for e in v:
        if isinstance(e, str):
            out.append(RawEntry(e))
        elif isinstance(e, dict):
            name = _first(e, ASSET_NAME_KEYS)
            if name is not None:
                out.append(
                    RawEntry(
                        str(name),
                        _opt_str(_first(e, ASSET_TYPE_KEYS)),
                        _opt_str(_first(e, ("package", "packageName"))),
                    )
                )
    return out


def _tags(v: Any) -> list[str] | None:
    """Observed key is ``tag`` (a list); the Swagger schema says ``tags``. Accept both."""
    if isinstance(v, list):
        return [str(t) for t in v]
    return None


def _source_meta(item: dict[str, Any]) -> dict[str, Any] | None:
    """Server-reported fields with no dedicated column, kept verbatim (``category`` e.g. SERVICE/DOCTYPE)."""
    meta = {k: item[k] for k in ("category", "since", "favorite") if item.get(k) is not None}
    return meta or None


def parse_assets(data: Any, package: str) -> tuple[list[RawAsset], list[str]]:
    """Returns (assets, warnings). Items without a usable name are reported, not invented."""
    assets: list[RawAsset] = []
    warnings: list[str] = []
    for idx, item in enumerate(_container(data, ASSET_LIST_KEYS, "package assets")):
        if not isinstance(item, dict):
            warnings.append(f"{package}: asset item #{idx} is not an object; skipped")
            continue
        name = _first(item, ASSET_NAME_KEYS)
        if name is None:
            warnings.append(f"{package}: asset item #{idx} has no recognisable name; skipped")
            continue
        refs_err = _first(item, ("referencesError",))
        deps_err = _first(item, ("dependentsError",))
        assets.append(
            RawAsset(
                qualified_name=str(name),
                asset_type=_opt_str(_first(item, ASSET_TYPE_KEYS)),
                subtype=_opt_str(_first(item, ("subtype", "subType"))),
                display_name=_opt_str(_first(item, ("displayName", "label"))),
                description=_opt_str(_first(item, ("description", "comment"))),
                visibility=_opt_str(_first(item, ("visibility", "scope", "visible"))),
                deprecated=_opt_bool(_first(item, ("deprecated", "isDeprecated"))),
                version=_opt_str(_first(item, ("version",))),
                tags=_tags(_first(item, ("tags", "tag"))),
                source=_source_meta(item),
                raw=item,
                checksum=_opt_str(_first(item, CHECKSUM_VALUE_KEYS)),
                references=_entries(_first(item, REFERENCE_KEYS)),
                dependents=_entries(_first(item, DEPENDENT_KEYS)),
                references_error=_opt_str(refs_err),
                dependents_error=_opt_str(deps_err),
            )
        )
    return assets, warnings


def parse_checksums(data: Any) -> dict[AssetKey, str] | None:
    """``None`` when the payload carries no usable checksums (caller falls back)."""
    try:
        items = _container(data, CHECKSUM_LIST_KEYS, "checksums")
    except SourceParseError:
        return None
    out: dict[AssetKey, str] = {}
    for it in items:
        if not isinstance(it, dict):
            continue
        name = _first(it, ASSET_NAME_KEYS)
        typ = _first(it, ASSET_TYPE_KEYS)
        val = _first(it, CHECKSUM_VALUE_KEYS)
        if name is not None and typ is not None and val is not None:
            out[(str(name), str(typ))] = str(val)
    return out or None
