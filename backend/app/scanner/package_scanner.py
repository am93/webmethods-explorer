"""Fetch phase for one package: checksums -> listing -> adapters (no DB access)."""
from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import TypeVar

from app.scanner.adapter_scanner import fetch_adapter_assets
from app.scanner.asset_scanner import prepare_asset
from app.scanner.asset_types import normalize_asset_type
from app.scanner.checksum_scanner import known_unchanged
from app.scanner.inventory_source import AssetKey, InventorySource, RawAsset

log = logging.getLogger("wm_explorer.scanner")
T = TypeVar("T")
Guard = Callable[[Callable[[], Awaitable[T]], str], Awaitable[T]]  # (call, label) -> result


@dataclass
class FetchedPackage:
    package: str
    assets: list[RawAsset] = field(default_factory=list)
    warnings: list[tuple[str, str]] = field(default_factory=list)  # (category, message)
    used_checksums: bool = False


async def fetch_package(
    source: InventorySource,
    package: str,
    db_checksums: dict[AssetKey, str],
    *,
    force: bool,
    guard: Guard,
) -> FetchedPackage:
    out = FetchedPackage(package)
    reported: dict[AssetKey, str] | None = None
    if not force:
        try:
            reported = await guard(lambda: source.get_checksums(package), f"checksums:{package}")
        except Exception as exc:  # noqa: BLE001 - optimisation only; fall back to full read
            log.warning("checksums unavailable for %s: %s", package, exc)
            out.warnings.append(("api", f"{package}: checksums unavailable ({exc}); read full listing"))
    if reported:
        reported = {(qn, normalize_asset_type(t)): c for (qn, t), c in reported.items()}
    skip = known_unchanged(db_checksums, reported)
    out.used_checksums = bool(skip)
    assets = await guard(lambda: source.list_package_assets(package, skip), f"assets:{package}")
    adapters, warns = await fetch_adapter_assets(source, package, guard)
    out.warnings.extend(("api", w) for w in warns)
    # With several packages in flight a global drain could hand package B's warnings to package A:
    # sources that can attribute warnings per package say so with ``drain_package_warnings``.
    drain = getattr(source, "drain_package_warnings", None)
    out.warnings.extend(("extraction", w) for w in (drain(package) if drain else source.drain_warnings()))
    seen: dict[AssetKey, RawAsset] = {}
    for ra in [*assets, *adapters]:
        ra = prepare_asset(ra, package)
        key = (ra.qualified_name, ra.asset_type or "")
        if key in seen and not seen[key].stub:
            msg = f"{package}: duplicate asset {key[0]} ({key[1]}) in listing; first kept"
            out.warnings.append(("extraction", msg))
            continue
        seen[key] = ra
    out.assets = list(seen.values())
    return out
