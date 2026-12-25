from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.services import backup_service as svc

router = APIRouter(prefix="/api", tags=["backup"])


class BackupOut(BaseModel):
    file: str
    size: int
    created_at: str


class RestoreIn(BaseModel):
    file: str = Field(max_length=200)


def _out(i: svc.BackupInfo) -> BackupOut:
    return BackupOut(file=i.file, size=i.size, created_at=i.created_at.isoformat())


@router.post("/backup", response_model=BackupOut)
def create_backup(request: Request):
    return _out(svc.create_backup(request.app.state.paths))


@router.get("/backups", response_model=list[BackupOut])
def list_backups(request: Request):
    return [_out(i) for i in svc.list_backups(request.app.state.paths)]


@router.get("/backup/restore")
def restore_status(request: Request):
    return {"staged": svc.pending_restore_exists(request.app.state.paths)}


@router.delete("/backup/restore")
def cancel_restore(request: Request):
    svc.cancel_pending_restore(request.app.state.paths)
    return {"staged": False}


@router.post("/backup/restore")
def restore(body: RestoreIn, request: Request):
    try:
        info = svc.stage_restore(request.app.state.paths, body.file)
    except svc.BackupError as exc:
        raise HTTPException(exc.status, str(exc)) from None
    return {"staged": True, "file": info.file, "restart_required": True}
