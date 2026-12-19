"""Response of ``GET /api/instances/{iid}/release-check`` (see docs/API_CONTRACT.md).

The frontend is built against these exact field names.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

Kind = Literal["shared_entity", "depends_on_pool_entity", "used_by_pool_entity",
               "depends_on_pool_package", "used_by_pool_package", "shared_package"]


class FindingEntity(BaseModel):
    id: str
    qualified_name: str
    type: str
    package: str
    tickets: list[str]


class FindingOther(BaseModel):
    id: str | None
    qualified_name: str | None
    package: str
    tickets: list[str]


class Finding(BaseModel):
    kind: Kind
    severity: int
    package: str  # the new ticket's side
    entity: FindingEntity
    other: FindingOther | None
    pool_tickets: list[str]
    relationship_type: str | None
    direction: Literal["uses", "used_by"] | None


class GNode(BaseModel):
    id: str  # "pkg:<name>"
    package: str
    role: Literal["pool", "new"]
    state: Literal["match", "dimmed", "new"]
    pool_tickets: list[str]
    new_entity_count: int
    finding_count: int


class GEdge(BaseModel):
    source: str
    target: str
    kind: Kind
    count: int


class ReleaseGraph(BaseModel):
    nodes: list[GNode]
    edges: list[GEdge]


class ReleaseSummary(BaseModel):
    shared_entity: int
    depends_on_pool_entity: int
    used_by_pool_entity: int
    depends_on_pool_package: int
    used_by_pool_package: int
    shared_package: int
    total: int
    conflicting_pool_packages: int
    new_ticket_entities: int
    new_ticket_packages: int


class ReleaseCheckOut(BaseModel):
    ticket: str
    pool: list[str]
    summary: ReleaseSummary
    findings: list[Finding]
    graph: ReleaseGraph
    warnings: list[str]
    truncated: bool
