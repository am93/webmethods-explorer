"""Pydantic models for the dependency/graph API (see docs/API_CONTRACT.md)."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class DependencyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    source_asset_id: str
    target_asset_id: str | None = None
    source_package: str
    target_package: str | None = None
    target_ref: str | None = None
    relationship_type: str
    discovery_method: str
    evidence_source: str
    confidence: str
    resolution_status: str
    extracted_at: datetime
    evidence: dict[str, Any] | None = None


class DependencyList(BaseModel):
    items: list[DependencyOut]
    truncated: bool = False


class DependencyPage(BaseModel):
    items: list[DependencyOut]
    total: int
    limit: int
    offset: int


class GraphFilters(BaseModel):
    asset_types: list[str] | None = None
    packages: list[str] | None = None
    relationship_types: list[str] | None = None
    discovery_methods: list[str] | None = None
    confidences: list[str] | None = None
    resolution_statuses: list[str] | None = None
    # drop edges between two assets of the same package (calls inside a package)
    hide_intra_package: bool = False


class RelatedExpansion(BaseModel):
    """Show only the entities of ``package`` that are related to the reference package ``anchor``.

    ``outgoing``: ``package`` is a dependency of ``anchor`` (rows anchor -> package);
    ``incoming``: ``package`` depends on ``anchor`` (rows package -> anchor).
    """

    anchor: str
    package: str
    direction: Literal["outgoing", "incoming"]


class RelatedRef(BaseModel):
    """The entity on the other side (in the reference package) of a relation, for hover info."""

    direction: Literal["used_by", "uses"]  # used_by: it uses this entity; uses: this entity uses it
    package: str
    label: str
    qualified_name: str
    relationship_type: str


class GraphRequest(BaseModel):
    instance_id: str
    level: Literal["package", "entity"] = "package"
    seeds: list[str] = Field(default_factory=list)
    direction: Literal["outgoing", "incoming", "both"] = "outgoing"
    depth: int = Field(default=1, ge=1, le=10)
    expand_packages: list[str] = Field(default_factory=list)
    expand_related: list[RelatedExpansion] = Field(default_factory=list)
    filters: GraphFilters = Field(default_factory=GraphFilters)
    max_nodes: int = Field(default=300, ge=1, le=5000)


class GraphNode(BaseModel):
    id: str
    kind: Literal["package", "asset", "unresolved"]
    label: str
    package: str | None = None
    asset_type: str | None = None
    asset_id: str | None = None
    expandable: bool = False
    expanded: bool = False
    related_open: bool = False  # package takes part in a 'related entities' expansion
    related: list[RelatedRef] = Field(default_factory=list)
    extraction_status: str | None = None
    coverage: float | None = None


class GraphEdge(BaseModel):
    id: str
    source: str
    target: str
    relationship_type: str
    confidence: str
    resolution_status: str
    discovery_methods: list[str]
    count: int
    has_error: bool


class GraphStats(BaseModel):
    nodes: int
    edges: int
    unresolved: int


class GraphResponse(BaseModel):
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    truncated: bool
    stats: GraphStats


class ImpactRequest(BaseModel):
    asset_ids: list[str]
    max_depth: int = Field(default=5, ge=1, le=25)
    max_nodes: int = Field(default=500, ge=1, le=10000)


class ImpactLevel(BaseModel):
    depth: int
    asset_ids: list[str]


class AssetLite(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    instance_id: str
    package_name: str
    qualified_name: str
    name: str
    asset_type: str
    extraction_status: str


class ImpactResponse(BaseModel):
    levels: list[ImpactLevel]
    assets: list[AssetLite]
    truncated: bool
