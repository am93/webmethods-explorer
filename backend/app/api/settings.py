from __future__ import annotations

from fastapi import APIRouter, Request

from app.api.deps import SessionDep
from app.services import settings_service as svc

router = APIRouter(prefix="/api/settings", tags=["settings"])


def _view(s, request: Request) -> dict:
    paths = request.app.state.paths
    return {
        "scheduled_scan": svc.get_scheduled_scan(s).model_dump(),
        "data_dir": str(paths.data),
        "backups_dir": str(paths.backups),
    }


@router.get("")
def get_settings(s: SessionDep, request: Request):
    return _view(s, request)


@router.put("")
def put_settings(body: svc.SettingsUpdate, s: SessionDep, request: Request):
    svc.update_settings(s, body)
    return _view(s, request)
