"""Pydantic models for the inventory API (see docs/API_CONTRACT.md)."""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_LIMIT = 500
_HOST_RE = re.compile(r"^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$|^\[[0-9A-Fa-f:.]+\]$")
_ENV_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class Page[T](BaseModel):
    items: list[T]
    total: int
    limit: int
    offset: int


class InstanceIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    host: str = Field(min_length=1, max_length=255)
    port: int = Field(ge=1, le=65535)
    protocol: Literal["http", "https"] = "https"
    username: str = Field(min_length=1, max_length=200)
    verify_tls: bool = True
    ca_bundle_path: str | None = Field(default=None, max_length=1024)
    timeout_s: int = Field(default=30, ge=1, le=600)
    scan_config: dict[str, Any] = Field(default_factory=dict)
    # Write-only. Stored in the OS keyring, never in SQLite, never returned.
    password: str | None = Field(default=None, repr=False)
    # Alternative to password: name of an env var holding it (keyring-less hosts).
    credential_env: str | None = Field(default=None, max_length=200)

    @field_validator("scan_config", mode="before")
    @classmethod
    def _null_scan_config(cls, v: Any) -> Any:
        return {} if v is None else v

    @model_validator(mode="after")
    def _folder_needs_path(self) -> InstanceIn:
        cfg = self.scan_config
        if cfg.get("source") == "folder" and not str(cfg.get("folder_path") or "").strip():
            raise ValueError("scan_config.folder_path is required for a local-folder instance")
        return self

    @field_validator("name", "username")
    @classmethod
    def _strip(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("must not be blank")
        return v

    @field_validator("host")
    @classmethod
    def _host(cls, v: str) -> str:
        v = v.strip()
        if not _HOST_RE.match(v):
            raise ValueError("host must be a hostname or IP without scheme, port or path")
        return v

    @field_validator("credential_env")
    @classmethod
    def _env(cls, v: str | None) -> str | None:
        if v is not None and not _ENV_RE.match(v):
            raise ValueError("invalid environment variable name")
        return v


class InstanceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    host: str
    port: int
    protocol: str
    username: str
    has_credentials: bool
    verify_tls: bool
    ca_bundle_path: str | None
    timeout_s: int
    scan_config: dict[str, Any]
    created_at: datetime
    updated_at: datetime


class Coverage(BaseModel):
    assets_total: int
    assets_with_dependency_errors: int
    ratio: float  # share of assets WITHOUT dependency errors (1.0 when empty)


class PackageOut(BaseModel):
    id: str
    name: str
    version: str | None
    enabled: bool | None
    description: str | None
    asset_count: int
    last_scanned_at: datetime | None
    coverage: Coverage


class TreeNode(BaseModel):
    kind: Literal["folder", "asset", "group"]
    key: str
    label: str
    asset_type: str | None = None
    asset_id: str | None = None
    child_count: int | None = None


class TreeOut(BaseModel):
    nodes: list[TreeNode]


class AssetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    instance_id: str
    package_name: str
    qualified_name: str
    namespace_path: str
    name: str
    asset_type: str
    subtype: str | None
    display_name: str | None
    description: str | None
    visibility: str | None
    deprecated: bool | None
    version: str | None
    tags: list[str] | None
    checksum: str | None
    first_discovered_at: datetime
    last_scanned_at: datetime | None
    last_modified_at: datetime | None
    extraction_status: str
    extraction_error: str | None
    references_error: str | None
    dependents_error: str | None


class AssetDetail(AssetOut):
    raw: dict[str, Any] | None


class AssetTypeCount(BaseModel):
    asset_type: str
    count: int
