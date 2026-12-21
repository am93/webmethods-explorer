"""Scan endpoints (docs/API_CONTRACT.md "Scans")."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, select

from app.api.deps import SessionDep
from app.api.schemas import MAX_LIMIT, Page
from app.database.models import Scan, ScanError
from app.services.scan_service import (
    ACTIVE_STATUSES,
    InstanceNotFoundError,
    ScanConflictError,
    ScanNotActiveError,
    get_manager,
)

router = APIRouter(prefix="/api/scans", tags=["scans"])


class ScanIn(BaseModel):
    instance_id: str
    kind: Literal["full", "incremental", "package", "code", "code_incremental"] = "incremental"
    package: str | None = None


class ScanOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    instance_id: str
    kind: str
    status: str
    complete: bool
    target_package: str | None
    started_at: datetime | None
    ended_at: datetime | None
    duration_s: float | None
    packages_scanned: int
    assets_discovered: int
    assets_updated: int
    assets_unchanged: int
    assets_removed: int
    dependencies_discovered: int
    unresolved_references: int
    extraction_errors: int
    api_errors: int
    progress: dict[str, Any] | None


class ScanErrorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    package_name: str | None
    asset_name: str | None
    phase: str | None
    category: str
    message: str
    created_at: datetime


def _out(s: Scan) -> ScanOut:
    dur = (s.ended_at - s.started_at).total_seconds() if s.started_at and s.ended_at else None
    data = {c: getattr(s, c) for c in ScanOut.model_fields if c != "duration_s"}
    return ScanOut(duration_s=dur, **data)


def _live_out(request: Request, s: Scan) -> ScanOut:
    """``_out`` with the in-memory progress of a scan running in this process: its row can lag behind while a
    long write (e.g. saving code references) holds the database. The row itself is never changed here."""
    out = _out(s)
    mgr = getattr(request.app.state, "scan_manager", None)
    if s.status in ACTIVE_STATUSES and mgr is not None:
        snap = mgr.live_snapshot(s.id)
        if snap is not None:
            counters, progress = snap
            out = out.model_copy(update={**counters, "progress": progress})
    return out


def _get(session, scan_id: str) -> Scan:
    scan = session.get(Scan, scan_id)
    if scan is None:
        raise HTTPException(404, "Scan not found")
    return scan


@router.post("", status_code=202, response_model=ScanOut)
async def start_scan(body: ScanIn, request: Request, session: SessionDep):
    if body.kind == "package" and not body.package:
        raise HTTPException(422, "package is required when kind=package")
    try:
        scan_id = await get_manager(request.app).start(body.instance_id, body.kind, body.package)
    except InstanceNotFoundError:
        raise HTTPException(404, "Instance not found") from None
    except ScanConflictError:
        raise HTTPException(409, "A scan is already queued or running for this instance") from None
    session.expire_all()
    return _out(_get(session, scan_id))


@router.get("", response_model=Page[ScanOut])
def list_scans(
    request: Request,
    session: SessionDep,
    instance_id: str | None = None,
    limit: int = Query(100, ge=1, le=MAX_LIMIT),
    offset: int = Query(0, ge=0),
):
    q = select(Scan)
    cq = select(func.count()).select_from(Scan)
    if instance_id:
        q, cq = q.where(Scan.instance_id == instance_id), cq.where(Scan.instance_id == instance_id)
    q = q.order_by(Scan.started_at.desc().nulls_first(), Scan.id.desc()).limit(limit).offset(offset)
    items = [_live_out(request, s) for s in session.scalars(q)]
    return Page[ScanOut](items=items, total=session.scalar(cq) or 0, limit=limit, offset=offset)


@router.get("/{scan_id}", response_model=ScanOut)
def get_scan(scan_id: str, request: Request, session: SessionDep):
    return _live_out(request, _get(session, scan_id))


@router.post("/{scan_id}/cancel", response_model=ScanOut)
def cancel_scan(scan_id: str, request: Request, session: SessionDep):
    scan = _get(session, scan_id)
    if scan.status not in ACTIVE_STATUSES:
        raise HTTPException(409, f"Scan already finished ({scan.status})")
    try:
        get_manager(request.app).request_cancel(scan_id)
    except ScanNotActiveError:
        raise HTTPException(409, "Scan is not running in this process") from None
    return _out(scan)


@router.get("/{scan_id}/errors", response_model=Page[ScanErrorOut])
def scan_errors(
    scan_id: str,
    session: SessionDep,
    limit: int = Query(100, ge=1, le=MAX_LIMIT),
    offset: int = Query(0, ge=0),
):
    _get(session, scan_id)
    where = ScanError.scan_id == scan_id
    total = session.scalar(select(func.count()).select_from(ScanError).where(where)) or 0
    rows = session.scalars(select(ScanError).where(where).order_by(ScanError.id).limit(limit).offset(offset))
    return Page[ScanErrorOut](
        items=[ScanErrorOut.model_validate(r) for r in rows], total=total, limit=limit, offset=offset
    )
