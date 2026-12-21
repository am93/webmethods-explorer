"""Responses of ``/api/instances/{iid}/git/*`` (the "Changes" view, see docs/API_CONTRACT.md).

The frontend is built against these exact field names.
"""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel


class GitWarningOut(BaseModel):
    code: str
    message: str


class ScanRefOut(BaseModel):
    id: str
    kind: str
    status: str
    ended_at: datetime


class GitStatusOut(BaseModel):
    is_repo: bool
    error: str | None  # not_folder_instance | not_a_repo | unsupported_repo (when is_repo is false)
    message: str | None
    prefix: str  # scanned folder relative to the repository root, POSIX, "" = the root
    head: str | None
    branch: str | None
    detached: bool
    shallow: bool
    partial: bool
    single_package: str | None  # package name when the scanned folder itself is one package
    last_scan: ScanRefOut | None
    warnings: list[GitWarningOut]


class CommitOut(BaseModel):
    sha: str
    short: str
    subject: str
    body_first_line: str
    author: str
    date: str  # author date, ISO 8601 with offset ("" for a broken commit)
    parents: list[str]
    is_merge: bool
    touches_folder: bool | None
    shallow: bool


class CommitPageOut(BaseModel):
    items: list[CommitOut]
    total: int
    offset: int
    limit: int
    has_more: bool
    truncated: bool
    warnings: list[GitWarningOut]


State = Literal["added", "modified", "deleted", "renamed"]


class RenamedFromOut(BaseModel):
    package: str
    qualified_name: str


class ChangeEntityOut(BaseModel):
    id: str  # "ent:<package>/<qualified_name>"
    asset_id: str | None  # an alive asset of the last scan (for the details panel), else null
    asset_ids: list[str]
    package: str
    qualified_name: str
    name: str
    type: str | None
    state: State
    renamed_from: RenamedFromOut | None
    in_scan: bool
    removed_in_scan: bool
    ghost: bool  # not in the last scan, or deleted in this selection
    from_java: bool
    file_count: int
    paths: list[str]


class ChangePackageOut(BaseModel):
    id: str  # "pkg:<name>"
    name: str
    changed: bool
    state: Literal["added", "modified", "deleted"]
    package_level_change: bool
    change_count: int
    entity_count: int
    package_level_files: int
    paths: list[str]
    renamed_away: list[str]
    in_scan: bool
    removed_in_scan: bool
    entities: list[str]  # ids of the returned entities of this package


class EntityEdgeOut(BaseModel):
    id: str
    source: str
    target: str
    relationship_types: list[str]
    count: int  # dependency rows


class PackageEdgeOut(BaseModel):
    id: str
    source: str
    target: str
    count: int  # entity edges aggregated
    relationship_types: list[str]


class RangeOut(BaseModel):
    kind: Literal["commit", "range"]
    from_sha: str | None  # older selected commit (range only)
    to_sha: str
    base_sha: str | None  # tree actually compared against (null = empty tree or unavailable)
    linear: bool  # from_sha is an ancestor of to_sha


class OutsideOut(BaseModel):
    count: int
    sample: list[str]


class TotalsOut(BaseModel):
    packages: int
    entities: int
    entities_returned: int
    files: int


class LimitsOut(BaseModel):
    max_entities: int
    max_entity_edges: int
    max_paths: int
    max_outside_sample: int
    max_changed_files: int


class ChangesOut(BaseModel):
    range: RangeOut
    complete: bool
    truncated: bool
    packages: list[ChangePackageOut]
    entities: list[ChangeEntityOut]
    entity_edges: list[EntityEdgeOut]
    package_edges: list[PackageEdgeOut]
    ghosts: list[str]
    outside: OutsideOut
    ignored_count: int
    totals: TotalsOut
    last_scan: ScanRefOut | None
    warnings: list[GitWarningOut]
    limits: LimitsOut
