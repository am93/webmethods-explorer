from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel

from app.database.database import database_status
from app.portable.single_instance import APP_ID
from app.security import is_loopback_client
from app.services.scan_service import get_manager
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


class ApplicationInfo(BaseModel):
    app: str
    instance_id: str | None
    can_shutdown: bool


class ShutdownAccepted(BaseModel):
    status: str


def _from_this_computer(request: Request) -> bool:
    return request.client is not None and is_loopback_client(request.client.host)


@router.get("/application", response_model=ApplicationInfo)
def application_info(request: Request) -> ApplicationInfo:
    state = request.app.state
    return ApplicationInfo(
        app=APP_ID,
        instance_id=getattr(state, "instance_id", None),
        can_shutdown=hasattr(state, "request_shutdown") and _from_this_computer(request),
    )


@router.post("/application/shutdown", response_model=ShutdownAccepted, status_code=202)
async def shutdown(request: Request, background: BackgroundTasks) -> ShutdownAccepted:
    if not _from_this_computer(request):
        raise HTTPException(403, "The app can only be shut down from the computer it runs on.")
    stop = getattr(request.app.state, "request_shutdown", None)
    if stop is None:
        raise HTTPException(409, "Shut down is only available when the app is started with its own launcher. "
                                 "Stop the server process where you started it.")
    # No new scan from here on (scheduler or request); running ones end the normal way: nothing is removed.
    get_manager(request.app).cancel_all()
    background.add_task(stop)  # after the response has been sent
    return ShutdownAccepted(status="stopping")
