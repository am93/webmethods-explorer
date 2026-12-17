"""InventorySource over the read-only ISConnector.

Maps only what the connector exposes. All response interpretation lives in
``is_parsing.py`` (UNVERIFIED). Service input parameter names below are UNVERIFIED guesses.
"""
from __future__ import annotations

from typing import Any

from app.scanner import is_parsing
from app.scanner.asset_types import normalize_asset_type
from app.scanner.inventory_source import (
    AssetKey,
    PackageInfo,
    RawAsset,
    SourceError,
)
from app.scanner.is_connector import (
    ISConnector,
    ISConnectorConfig,
    ISError,
    ISNotAllowedError,
)


def _wrap(exc: ISError) -> SourceError:
    cat = {"auth": "permission", "permission": "permission", "timeout": "timeout"}.get(exc.category, "api")
    retry = exc.category not in ("auth", "permission", "tls", "other")
    err = SourceError(exc.message, category=cat, retryable=retry)
    err.__cause__ = exc
    return err


class ISInventorySource:
    evidence_source = "pub.assets:getPackageAssetsWithFilter"  # UNVERIFIED service name usage

    def __init__(
        self, config: ISConnectorConfig, connector: ISConnector | None = None, expand_packages: bool = False
    ):
        self._connector = connector or ISConnector(config)
        # The expanded listing is one very large response on big servers; names-only by default.
        self._expand_packages = expand_packages
        self._warnings: list[str] = []

    async def __aenter__(self) -> ISInventorySource:
        await self._connector.__aenter__()
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self._connector.__aexit__(*exc)

    def drain_warnings(self) -> list[str]:
        w, self._warnings = self._warnings, []
        return w

    async def list_packages(self) -> list[PackageInfo]:
        try:
            result = await self._connector.list_packages(expand=self._expand_packages)
            return is_parsing.parse_packages(result.data)
        except ISError as exc:
            raise _wrap(exc) from None

    async def list_asset_types(self) -> list[str]:
        try:
            return is_parsing.parse_asset_types((await self._connector.list_asset_types()).data)
        except ISError as exc:
            raise _wrap(exc) from None

    async def list_package_assets(
        self, package: str, known_unchanged: frozenset[AssetKey] = frozenset()
    ) -> list[RawAsset]:
        # known_unchanged is ignored: the connector has no per-asset fetch that is verified,
        # so the full listing is read and the scanner compares checksums itself.
        data: Any
        try:
            try:
                # UNVERIFIED: service name is documented (11.1 release notes snippet) but its
                # input names ("packageName") and response are guesses. Disabled by default.
                data = (
                    await self._connector.invoke_service(
                        "pub.assets:getPackageAssetsWithFilter", {"packageName": package}
                    )
                ).data
            except ISNotAllowedError:
                # Fallback: GET /admin/asset?package=<p>  (UNVERIFIED path semantics/param name).
                data = (await self._connector.list_assets({"package": package})).data
        except ISError as exc:
            raise _wrap(exc) from None
        assets, warnings = is_parsing.parse_assets(data, package)
        self._warnings.extend(warnings)
        return assets

    async def get_checksums(self, package: str) -> dict[AssetKey, str] | None:
        try:
            res = await self._connector.invoke_service(
                "pub.assets:getChecksums", {"packageName": package}  # input name UNVERIFIED
            )
        except ISNotAllowedError:
            return None  # invokes disabled: no checksum optimisation, scanner hashes locally
        except ISError as exc:
            raise _wrap(exc) from None
        raw = is_parsing.parse_checksums(res.data)
        if raw is None:
            return None
        return {(qn, normalize_asset_type(t)): c for (qn, t), c in raw.items()}

    async def list_adapter_assets(self, package: str) -> list[RawAsset]:
        # The connector registers no pub.art.* operation (docs/IS_API_NOTES.md), so adapter
        # listings are not available from a real server yet.
        return []
