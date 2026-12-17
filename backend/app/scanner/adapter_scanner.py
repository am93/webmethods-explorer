"""Adapter asset listings (connections, listeners, notifications). Availability depends on
the installed adapters, so a failure is a warning, never a package failure."""
from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable

from app.scanner.inventory_source import InventorySource, RawAsset

log = logging.getLogger("wm_explorer.scanner")


async def fetch_adapter_assets[T](
    source: InventorySource, package: str, guard: Callable[[Callable[[], Awaitable[T]], str], Awaitable[T]]
) -> tuple[list[RawAsset], list[str]]:
    try:
        return await guard(lambda: source.list_adapter_assets(package), f"adapters:{package}"), []
    except Exception as exc:  # noqa: BLE001 - reported as a warning, scan continues
        log.warning("adapter listing failed for %s: %s", package, exc)
        return [], [f"{package}: adapter listing failed: {exc}"]
