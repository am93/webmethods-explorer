from __future__ import annotations

import logging
import os
from pathlib import Path

from fastapi import APIRouter, HTTPException, Response
from sqlalchemy import delete, exists
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import SessionDep, TestResult
from app.api.schemas import InstanceIn, InstanceOut
from app.database import repository as repo
from app.database.models import IntegrationServerInstance, Scan
from app.scanner.folder_source import FolderInventorySource
from app.scanner.inventory_source import SourceError
from app.security import is_network_path
from app.services.scan_service import ACTIVE_STATUSES

log = logging.getLogger("wm_explorer.instances")
router = APIRouter(prefix="/api/instances", tags=["instances"])


def _out(i: IntegrationServerInstance) -> InstanceOut:
    return InstanceOut(id=i.id, name=i.name, scan_config=i.scan_config or {},
                       created_at=i.created_at, updated_at=i.updated_at)


def _require(s: Session, iid: str) -> IntegrationServerInstance:
    inst = repo.get_instance(s, iid)
    if inst is None:
        raise HTTPException(404, "Instance not found")
    return inst


def _apply(inst: IntegrationServerInstance, body: InstanceIn) -> None:
    inst.name = body.name
    inst.scan_config = body.scan_config
    # legacy NOT NULL columns of the removed REST connection settings: unused placeholders
    inst.host = inst.host or "local-folder"
    inst.port = inst.port or 1
    inst.protocol = inst.protocol or "http"
    inst.username = inst.username or "-"
    inst.verify_tls = True if inst.verify_tls is None else inst.verify_tls
    inst.timeout_s = inst.timeout_s or 30


def _check_folder(body: InstanceIn) -> None:
    cfg = body.scan_config
    if cfg.get("source") == "folder":
        raw_path = str(cfg.get("folder_path") or "")
        expanded = os.path.expanduser(raw_path)  # unlike Path.expanduser, leaves an unknown ~user alone
        # after ~ (a home can be a share): opening a UNC path makes Windows send the user's credentials hash
        if is_network_path(expanded):
            raise HTTPException(422, "Network (UNC) paths are not accepted: use a local or mapped drive")
        path = Path(expanded)
        if not path.is_absolute() or not path.is_dir():
            raise HTTPException(422, f"Folder not found or not a directory (use an absolute path): {path}")
        cfg["folder_path"] = expanded  # scans do not expand ~


@router.get("", response_model=list[InstanceOut])
def list_instances(s: SessionDep):
    return [_out(i) for i in repo.list_instances(s)]


@router.post("", response_model=InstanceOut, status_code=201)
def create_instance(body: InstanceIn, s: SessionDep):
    _check_folder(body)
    if repo.instance_name_taken(s, body.name):
        raise HTTPException(409, "An instance with this name already exists")
    inst = IntegrationServerInstance()
    _apply(inst, body)
    s.add(inst)
    try:
        s.commit()
    except IntegrityError:
        s.rollback()
        raise HTTPException(409, "An instance with this name already exists") from None
    log.info("Created instance %s (%s)", inst.name, inst.id)
    return _out(inst)


@router.get("/{iid}", response_model=InstanceOut)
def get_instance(iid: str, s: SessionDep):
    return _out(_require(s, iid))


@router.put("/{iid}", response_model=InstanceOut)
def update_instance(iid: str, body: InstanceIn, s: SessionDep):
    inst = _require(s, iid)
    _check_folder(body)
    if repo.instance_name_taken(s, body.name, exclude_id=iid):
        raise HTTPException(409, "An instance with this name already exists")
    _apply(inst, body)
    s.commit()
    return _out(inst)


@router.delete("/{iid}", status_code=204)
def delete_instance(iid: str, s: SessionDep):
    _require(s, iid)
    active = exists().where(Scan.instance_id == iid, Scan.status.in_(ACTIVE_STATUSES))
    # one statement, so a scan cannot start between the check and the delete; children cascade in the database
    deleted = s.execute(delete(IntegrationServerInstance).where(IntegrationServerInstance.id == iid, ~active))
    if not deleted.rowcount:
        raise HTTPException(409, "A scan is queued or running: cancel it or wait for it to finish")
    s.commit()
    return Response(status_code=204)


@router.post("/{iid}/test", response_model=TestResult)
def test_instance(iid: str, s: SessionDep):
    inst = _require(s, iid)
    return _test_folder(str((inst.scan_config or {}).get("folder_path") or ""))


def _test_folder(path: str) -> TestResult:
    """'Connection test' of a local-folder instance: is it readable and does it hold packages?"""
    import asyncio

    async def run() -> TestResult:
        try:
            pkgs = await FolderInventorySource(path).list_packages()
        except SourceError as exc:
            return TestResult(ok=False, error_category="other",
                              steps=[{"name": "folder", "ok": False, "detail": str(exc)}])
        bad = sum(1 for p in pkgs if p.raw and "manifest_error" in p.raw)
        return TestResult(
            ok=True,
            steps=[{"name": "folder", "ok": True, "detail": f"{len(pkgs)} packages found"
                    + (f" ({bad} with an unreadable manifest.v3)" if bad else "")}],
        )

    return asyncio.run(run())
