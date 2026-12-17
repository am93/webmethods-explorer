"""Inventory source backed by a JSON directory (layout documented in docs/FIXTURES.md).

The JSON uses OUR normalized shape (not the Integration Server's wire format), so it is
verified by construction and also works as a demo mode:
``scan_config = {"source": "fixture", "fixture_dir": "/abs/path"}``.
"""
from __future__ import annotations

import asyncio
import json
from datetime import datetime
from pathlib import Path
from typing import Any

from app.scanner.inventory_source import (
    AssetKey,
    PackageInfo,
    RawAsset,
    RawEntry,
    SourceError,
    SourceParseError,
)


def _entries(items: Any, default_rel: str) -> list[RawEntry]:
    out: list[RawEntry] = []
    for it in items or []:
        if isinstance(it, str):
            out.append(RawEntry(it, relationship_type=default_rel))
        else:
            out.append(
                RawEntry(
                    it["qualified_name"],
                    it.get("asset_type"),
                    it.get("package"),
                    it.get("relationship_type", default_rel),
                )
            )
    return out


def asset_from_dict(d: dict[str, Any]) -> RawAsset:
    lm = d.get("last_modified_at")
    return RawAsset(
        qualified_name=d["qualified_name"],
        asset_type=d.get("asset_type"),
        subtype=d.get("subtype"),
        display_name=d.get("display_name"),
        description=d.get("description"),
        visibility=d.get("visibility"),
        deprecated=d.get("deprecated"),
        version=d.get("version"),
        tags=d.get("tags"),
        source=d.get("source"),
        last_modified_at=datetime.fromisoformat(lm) if lm else None,
        raw=d.get("raw"),
        checksum=d.get("checksum"),
        references=_entries(d.get("references"), "references"),
        dependents=_entries(d.get("dependents"), "references"),
        references_error=d.get("references_error"),
        dependents_error=d.get("dependents_error"),
        extraction_status=d.get("extraction_status", "ok"),
        extraction_error=d.get("extraction_error"),
    )


class FixtureInventorySource:
    evidence_source = "fixture"

    def __init__(self, root: str | Path, *, latency_s: float = 0.0):
        self.root = Path(root)
        self.latency_s = latency_s  # optional artificial delay (demo / cancellation tests)

    async def __aenter__(self) -> FixtureInventorySource:
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    def drain_warnings(self) -> list[str]:
        return []

    # -- helpers
    def _read(self, rel: str, *, required: bool = True) -> Any:
        path = self.root / rel
        if not path.is_file():
            if required:
                raise SourceError(f"fixture file missing: {rel}", retryable=False)
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise SourceParseError(f"fixture file unreadable: {rel}: {exc}") from None

    async def _tick(self, package: str | None = None) -> None:
        if self.latency_s:
            await asyncio.sleep(self.latency_s)
        failures = self._read("failures.json", required=False) or {}
        if package is not None and package in failures.get("packages", {}):
            spec = failures["packages"][package]
            raise SourceError(
                spec.get("error", "simulated failure"),
                category=spec.get("category", "api"),
                retryable=bool(spec.get("retryable", False)),
            )

    def _pkg_dir(self, package: str) -> str:
        if "/" in package or "\\" in package or package.startswith("."):
            raise SourceError(f"illegal package name {package!r}", retryable=False)
        return f"packages/{package}"

    # -- protocol
    async def list_packages(self) -> list[PackageInfo]:
        await self._tick()
        data = self._read("packages.json")
        return [
            PackageInfo(p["name"], p.get("version"), p.get("enabled"), p.get("description"), p)
            for p in data["packages"]
        ]

    async def list_asset_types(self) -> list[str]:
        await self._tick()
        return list(self._read("asset_types.json", required=False) or [])

    async def list_package_assets(
        self, package: str, known_unchanged: frozenset[AssetKey] = frozenset()
    ) -> list[RawAsset]:
        await self._tick(package)
        data = self._read(f"{self._pkg_dir(package)}/assets.json")
        out: list[RawAsset] = []
        for d in data["assets"]:
            a = asset_from_dict(d)
            if a.asset_type and (a.qualified_name, a.asset_type) in known_unchanged and a.checksum:
                # Honour the optimisation like a real source would: no details fetched.
                a = RawAsset(a.qualified_name, a.asset_type, checksum=a.checksum, stub=True)
            out.append(a)
        return out

    async def get_checksums(self, package: str) -> dict[AssetKey, str] | None:
        await self._tick(package)
        data = self._read(f"{self._pkg_dir(package)}/checksums.json", required=False)
        if data is None:
            return None
        return {(c["qualified_name"], c["asset_type"]): c["checksum"] for c in data["checksums"]}

    async def list_adapter_assets(self, package: str) -> list[RawAsset]:
        await self._tick(package)
        data = self._read(f"{self._pkg_dir(package)}/adapters.json", required=False)
        return [asset_from_dict(d) for d in (data or {}).get("assets", [])]
