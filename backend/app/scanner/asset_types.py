"""Extensible asset-type registry.

Canonical keys are what is stored in ``asset.asset_type``. Raw type strings reported by a
source are mapped to a canonical key through aliases. A type the registry does not know is
**stored exactly as reported** (stripped) - it is never dropped, renamed or guessed - and is
remembered in ``unknown_seen`` so the UI/ops can see which types still need a label.

The alias lists below are a convenience for the bundled fixtures and for spellings that
are plausible for Integration Server; they are NOT verified against a real server
(see docs/LOCAL_FOLDER.md). Add real spellings with :func:`register_asset_type`.
"""
from __future__ import annotations

import re
import threading
from dataclasses import dataclass

UNKNOWN_TYPE = "unknown"  # only used when the source reports no type at all
_TOKEN_RE = re.compile(r"[^a-z0-9]+")


def _token(value: str) -> str:
    return _TOKEN_RE.sub("", value.lower())


@dataclass(frozen=True)
class AssetTypeInfo:
    key: str
    label: str
    aliases: tuple[str, ...] = ()


class AssetTypeRegistry:
    def __init__(self) -> None:
        self._by_key: dict[str, AssetTypeInfo] = {}
        self._by_token: dict[str, str] = {}
        self._unknown: set[str] = set()
        self._lock = threading.Lock()

    def register(self, info: AssetTypeInfo) -> None:
        with self._lock:
            self._by_key[info.key] = info
            for name in (info.key, *info.aliases):
                self._by_token[_token(name)] = info.key

    def normalize(self, raw: str | None) -> str:
        """Canonical key for ``raw``; unknown types are returned unchanged (stripped)."""
        if raw is None or not str(raw).strip():
            return UNKNOWN_TYPE
        text = str(raw).strip()
        key = self._by_token.get(_token(text))
        if key is not None:
            return key
        with self._lock:
            self._unknown.add(text)
        return text

    def observe(self, raw_types: list[str]) -> None:
        for t in raw_types:
            self.normalize(t)

    def label(self, key: str) -> str:
        info = self._by_key.get(key)
        return info.label if info else key

    def known_keys(self) -> list[str]:
        return sorted(self._by_key)

    @property
    def unknown_seen(self) -> frozenset[str]:
        return frozenset(self._unknown)


REGISTRY = AssetTypeRegistry()

for _info in (
    # Spellings marked (real) were reported by GET /admin/assettype / package asset listings of a
    # real IS 11.1; the rest are plausible guesses used by the bundled fixtures.
    AssetTypeInfo("flow", "Flow service", ("flowService", "Flow Service")),  # (real) "Flow Service"
    AssetTypeInfo("java", "Java service", ("javaService", "Java Service")),  # (real) "Java Service"
    AssetTypeInfo("adapter_service", "Adapter service", ("adapterService", "Adapter Service")),  # (real)
    AssetTypeInfo(
        "document", "Document type",
        ("documentType", "record", "Document Type",  # "record" = node_type of a document type in node.ndf
         # (real) document-type flavours; the exact flavour is kept in asset.subtype
         "PUBLISHABLE_DOCUMENT_TYPE_ASSET", "NON_PUBLISHABLE_DOCUMENT_TYPE_ASSET",
         "ANONYMOUS_DOCUMENT_ASSET", "RUNTIME_NOTIFICATION_DOCUMENT_TYPE_ASSET"),
    ),
    AssetTypeInfo("schema", "Schema", ("SCHEMA",)),  # (real)
    AssetTypeInfo("rest_descriptor", "REST API descriptor", ("restDescriptor", "restApiDescriptor")),
    AssetTypeInfo("trigger", "Trigger", ("jmsTrigger", "brokerTrigger", "JMS_TRIGGER")),  # (real) JMS_TRIGGER
    AssetTypeInfo(
        "adapter_connection", "Adapter connection",
        ("adapterConnection", "connection", "Adapter Connection",  # (real)
         "JDBC_ADAPTER_CONNECTION", "SAP_ADAPTER_CONNECTION", "MQ_ADAPTER_CONNECTION"),  # (real)
    ),
    AssetTypeInfo("adapter_listener", "Adapter listener", ("adapterListener", "listener")),
    AssetTypeInfo("adapter_notification", "Adapter notification", ("adapterNotification",)),
):
    REGISTRY.register(_info)


def register_asset_type(key: str, label: str | None = None, aliases: tuple[str, ...] = ()) -> None:
    REGISTRY.register(AssetTypeInfo(key, label or key, aliases))


def normalize_asset_type(raw: str | None) -> str:
    return REGISTRY.normalize(raw)
