from __future__ import annotations

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.database.database import database_status
from app.version import get_version_info

router = APIRouter(prefix="/api", tags=["application"])


class Health(BaseModel):
    status: str


class VersionInfo(BaseModel):
    version: str
    build_date: str
    git_commit: str


class DatabaseStatus(BaseModel):
    path: str
    schema_revision: str | None
    sqlite_version: str
    counts: dict[str, int]


@router.get("/health", response_model=Health)
def health() -> Health:
    return Health(status="ok")


@router.get("/version", response_model=VersionInfo)
def version() -> VersionInfo:
    return VersionInfo(**get_version_info())


@router.get("/database/status", response_model=DatabaseStatus)
def db_status(request: Request) -> DatabaseStatus:
    return DatabaseStatus(**database_status(request.app.state.engine))
