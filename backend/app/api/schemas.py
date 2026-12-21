"""Pydantic models for the inventory API (see docs/API_CONTRACT.md)."""
from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.security import sanitize_raw
from app.services.scan_config import MAX_CONCURRENCY, MIN_CONCURRENCY, is_valid_concurrency

MAX_LIMIT = 500


class Page[T](BaseModel):
    items: list[T]
    total: int
    limit: int
    offset: int


class InstanceIn(BaseModel):
    """A local folder holding a copy of the Integration Server ``Packages`` directory."""

    name: str = Field(min_length=1, max_length=200)
    scan_config: dict[str, Any] = Field(default_factory=dict)

    @field_validator("scan_config", mode="before")
    @classmethod
    def _null_scan_config(cls, v: Any) -> Any:
        return {} if v is None else v

    @model_validator(mode="after")
    def _folder_needs_path(self) -> InstanceIn:
        cfg = self.scan_config
        if cfg.get("concurrency") is None:
            cfg.pop("concurrency", None)  # absent / null -> default (see services/scan_config.py)
        elif not is_valid_concurrency(cfg["concurrency"]):
            raise ValueError(
                f"scan_config.concurrency must be a whole number from {MIN_CONCURRENCY} to {MAX_CONCURRENCY}"
            )
        if cfg.get("source") in (None, "", "folder"):
            cfg["source"] = "folder"
            if not str(cfg.get("folder_path") or "").strip():
                raise ValueError("scan_config.folder_path is required")
        return self

    @field_validator("name")
    @classmethod
    def _strip(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("must not be blank")
        return v


class InstanceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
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


class PackageTicket(BaseModel):
    ticket: str
    asset_count: int  # non-removed assets of the package carrying this ticket


class PackageTicketsOut(BaseModel):
    package: str
    tickets: list[PackageTicket]  # naturally sorted (prefix, then number)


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
    last_change_date: date | None = None
    tickets: list[str] = []


class AssetDetail(AssetOut):
    raw: dict[str, Any] | None

    @field_validator("raw")
    @classmethod
    def _redact(cls, v):  # data stored by older versions may still hold secret-looking values
        return sanitize_raw(v)


class AssetTypeCount(BaseModel):
    asset_type: str
    count: int
