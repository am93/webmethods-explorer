"""SQLAlchemy 2.x models. Every server-scoped table carries ``instance_id``."""
from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    return datetime.now(UTC)


def new_id() -> str:
    return uuid.uuid4().hex


class Base(DeclarativeBase):
    pass


class IntegrationServerInstance(Base):
    __tablename__ = "integration_server_instance"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), unique=True)
    host: Mapped[str] = mapped_column(String(255))
    port: Mapped[int] = mapped_column(Integer)
    protocol: Mapped[str] = mapped_column(String(5), default="https")
    username: Mapped[str] = mapped_column(String(200))
    # Reference into the OS credential store. The password itself is never persisted here.
    credential_ref: Mapped[str | None] = mapped_column(String(255))
    verify_tls: Mapped[bool] = mapped_column(Boolean, default=True)
    ca_bundle_path: Mapped[str | None] = mapped_column(String(1024))
    timeout_s: Mapped[int] = mapped_column(Integer, default=30)
    scan_config: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class Package(Base):
    __tablename__ = "package"
    __table_args__ = (UniqueConstraint("instance_id", "name"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    instance_id: Mapped[str] = mapped_column(
        ForeignKey("integration_server_instance.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(255), index=True)
    version: Mapped[str | None] = mapped_column(String(100))
    enabled: Mapped[bool | None] = mapped_column(Boolean)
    description: Mapped[str | None] = mapped_column(Text)
    raw: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_scanned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Asset(Base):
    __tablename__ = "asset"
    __table_args__ = (
        UniqueConstraint("instance_id", "package_name", "qualified_name", "asset_type"),
        Index("ix_asset_instance_pkg", "instance_id", "package_name"),
        Index("ix_asset_instance_type", "instance_id", "asset_type"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    instance_id: Mapped[str] = mapped_column(
        ForeignKey("integration_server_instance.id", ondelete="CASCADE"), index=True
    )
    package_id: Mapped[str | None] = mapped_column(ForeignKey("package.id", ondelete="CASCADE"))
    package_name: Mapped[str] = mapped_column(String(255))
    qualified_name: Mapped[str] = mapped_column(String(1024), index=True)
    namespace_path: Mapped[str] = mapped_column(String(1024), index=True, default="")
    name: Mapped[str] = mapped_column(String(512), index=True)
    asset_type: Mapped[str] = mapped_column(String(100))
    subtype: Mapped[str | None] = mapped_column(String(100))
    display_name: Mapped[str | None] = mapped_column(String(512))
    description: Mapped[str | None] = mapped_column(Text)
    visibility: Mapped[str | None] = mapped_column(String(50))
    deprecated: Mapped[bool | None] = mapped_column(Boolean)
    version: Mapped[str | None] = mapped_column(String(100))
    tags: Mapped[list[str] | None] = mapped_column(JSON)
    source: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    raw: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    checksum: Mapped[str | None] = mapped_column(String(128), index=True)
    first_discovered_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_scanned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_modified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    extraction_status: Mapped[str] = mapped_column(String(20), default="ok")
    extraction_error: Mapped[str | None] = mapped_column(Text)
    references_error: Mapped[str | None] = mapped_column(Text)
    dependents_error: Mapped[str | None] = mapped_column(Text)
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_change_date: Mapped[date | None] = mapped_column(Date)


class AssetTicket(Base):
    """Ticket numbers found in an asset's node comment (see app/scanner/change_log.py)."""

    __tablename__ = "asset_ticket"
    __table_args__ = (Index("ix_asset_ticket_instance_ticket", "instance_id", "ticket"),)

    asset_id: Mapped[str] = mapped_column(ForeignKey("asset.id", ondelete="CASCADE"), primary_key=True)
    instance_id: Mapped[str] = mapped_column(String(32))
    ticket: Mapped[str] = mapped_column(String(64), primary_key=True)


class TicketPoolEntry(Base):
    """A reference ticket of the release check (one pool per instance, see app/services/release_check.py)."""

    __tablename__ = "ticket_pool"

    instance_id: Mapped[str] = mapped_column(
        ForeignKey("integration_server_instance.id", ondelete="CASCADE"), primary_key=True
    )
    ticket: Mapped[str] = mapped_column(String(64), primary_key=True)
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Scan(Base):
    __tablename__ = "scan"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    instance_id: Mapped[str] = mapped_column(
        ForeignKey("integration_server_instance.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String(20))  # full | incremental | package | code
    status: Mapped[str] = mapped_column(String(20), default="queued")
    # Only a complete (non-partial, non-failed) scan may mark assets removed.
    complete: Mapped[bool] = mapped_column(Boolean, default=False)
    target_package: Mapped[str | None] = mapped_column(String(255))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    packages_scanned: Mapped[int] = mapped_column(Integer, default=0)
    assets_discovered: Mapped[int] = mapped_column(Integer, default=0)
    assets_updated: Mapped[int] = mapped_column(Integer, default=0)
    assets_unchanged: Mapped[int] = mapped_column(Integer, default=0)
    assets_removed: Mapped[int] = mapped_column(Integer, default=0)
    dependencies_discovered: Mapped[int] = mapped_column(Integer, default=0)
    unresolved_references: Mapped[int] = mapped_column(Integer, default=0)
    extraction_errors: Mapped[int] = mapped_column(Integer, default=0)
    api_errors: Mapped[int] = mapped_column(Integer, default=0)
    progress: Mapped[dict[str, Any] | None] = mapped_column(JSON)

    errors: Mapped[list[ScanError]] = relationship(cascade="all, delete-orphan")


class ScanError(Base):
    __tablename__ = "scan_error"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    scan_id: Mapped[str] = mapped_column(
        ForeignKey("scan.id", ondelete="CASCADE"), index=True
    )
    instance_id: Mapped[str] = mapped_column(String(32), index=True)
    package_name: Mapped[str | None] = mapped_column(String(255))
    asset_name: Mapped[str | None] = mapped_column(String(1024))
    phase: Mapped[str | None] = mapped_column(String(50))
    category: Mapped[str] = mapped_column(String(30))  # api|extraction|permission|timeout
    message: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Dependency(Base):
    """CONSUMER (source) -> DEPENDENCY (target)."""

    __tablename__ = "dependency"
    __table_args__ = (
        Index("ix_dep_instance_source", "instance_id", "source_asset_id"),
        Index("ix_dep_instance_target", "instance_id", "target_asset_id"),
        Index("ix_dep_pkgs", "instance_id", "source_package", "target_package"),
        # FK columns on their own: deleting assets/instances cascades through these
        Index("ix_dep_source_asset", "source_asset_id"),
        Index("ix_dep_target_asset", "target_asset_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    instance_id: Mapped[str] = mapped_column(
        ForeignKey("integration_server_instance.id", ondelete="CASCADE")
    )
    source_asset_id: Mapped[str] = mapped_column(ForeignKey("asset.id", ondelete="CASCADE"))
    target_asset_id: Mapped[str | None] = mapped_column(ForeignKey("asset.id", ondelete="SET NULL"))
    source_package: Mapped[str] = mapped_column(String(255))
    target_package: Mapped[str | None] = mapped_column(String(255))
    target_ref: Mapped[str | None] = mapped_column(String(1024))  # raw name, for unresolved
    relationship_type: Mapped[str] = mapped_column(String(50), default="references")
    discovery_method: Mapped[str] = mapped_column(String(30))  # server_reported|static|inferred
    evidence_source: Mapped[str] = mapped_column(String(100))
    confidence: Mapped[str] = mapped_column(String(20))
    resolution_status: Mapped[str] = mapped_column(String(20))  # resolved|unresolved|error
    extracted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    evidence: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    scan_id: Mapped[str | None] = mapped_column(ForeignKey("scan.id", ondelete="SET NULL"))


class AssetSnapshot(Base):
    __tablename__ = "asset_snapshot"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    asset_id: Mapped[str] = mapped_column(ForeignKey("asset.id", ondelete="CASCADE"), index=True)
    scan_id: Mapped[str | None] = mapped_column(ForeignKey("scan.id", ondelete="SET NULL"))
    checksum: Mapped[str | None] = mapped_column(String(128))
    raw: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    captured_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ApplicationSettings(Base):
    __tablename__ = "application_settings"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON)
