"""Source abstraction for the scanner.

The scan engine only talks to :class:`InventorySource`. Real response shapes of the
Integration Server are UNVERIFIED, so the IS-backed implementation (``is_source.py``) is
isolated behind this protocol and can be corrected later without touching the engine.
``FixtureInventorySource`` (fixture_source.py) reads a documented JSON directory
(docs/FIXTURES.md) and doubles as a demo mode.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol, runtime_checkable

AssetKey = tuple[str, str]  # (qualified_name, asset_type)


class SourceError(Exception):
    """A source-level failure. ``category``: api|extraction|permission|timeout."""

    category = "api"
    retryable = True

    def __init__(self, message: str, *, category: str | None = None, retryable: bool | None = None):
        super().__init__(message)
        if category is not None:
            self.category = category
        if retryable is not None:
            self.retryable = retryable


class SourceParseError(SourceError):
    """The source answered but the payload could not be interpreted. Not retryable."""

    retryable = False


@dataclass
class RawEntry:
    """One reference/dependent entry as reported for an asset."""

    qualified_name: str
    asset_type: str | None = None
    package: str | None = None
    relationship_type: str = "references"


@dataclass
class PackageInfo:
    name: str
    version: str | None = None
    enabled: bool | None = None
    description: str | None = None
    raw: dict[str, Any] | None = None


@dataclass
class RawAsset:
    """Normalized asset record. Absent metadata stays ``None``; nothing is invented."""

    qualified_name: str
    asset_type: str | None = None
    package_name: str = ""  # filled by the scanner from the package being scanned
    subtype: str | None = None
    display_name: str | None = None
    description: str | None = None
    visibility: str | None = None
    deprecated: bool | None = None
    version: str | None = None
    tags: list[str] | None = None
    source: dict[str, Any] | None = None
    last_modified_at: datetime | None = None
    raw: dict[str, Any] | None = None
    checksum: str | None = None  # server-reported checksum, if any
    references: list[RawEntry] = field(default_factory=list)
    dependents: list[RawEntry] = field(default_factory=list)
    references_error: str | None = None
    dependents_error: str | None = None
    extraction_status: str = "ok"  # ok | partial | error
    extraction_error: str | None = None
    # Placeholder returned for an asset the caller declared unchanged (known_unchanged);
    # carries only identity + checksum.
    stub: bool = False


@runtime_checkable
class InventorySource(Protocol):
    #: label stored as ``evidence_source`` on dependencies reported by this source
    evidence_source: str

    async def __aenter__(self) -> InventorySource: ...
    async def __aexit__(self, *exc: object) -> None: ...

    async def list_packages(self) -> list[PackageInfo]: ...

    async def list_asset_types(self) -> list[str]: ...

    async def list_package_assets(
        self, package: str, known_unchanged: frozenset[AssetKey] = frozenset()
    ) -> list[RawAsset]:
        """All assets of ``package``. For keys in ``known_unchanged`` the source MAY return a
        ``stub`` record instead of fetching details (the checksum optimisation)."""
        ...

    async def get_checksums(self, package: str) -> dict[AssetKey, str] | None:
        """Server checksums per asset, or ``None`` if the source cannot provide them."""
        ...

    async def list_adapter_assets(self, package: str) -> list[RawAsset]:
        """Adapter-specific assets (connections, listeners, notifications). May be empty."""
        ...

    def drain_warnings(self) -> list[str]:
        """Non-fatal problems (e.g. unparseable items) since the last call."""
        ...
