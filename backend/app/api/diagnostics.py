"""Diagnostics for a local-folder instance: a structure-only survey (safe to share)."""
from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException

from app.api.deps import SessionDep
from app.database.models import IntegrationServerInstance
from app.scanner.folder_source import survey
from app.version import get_version_info

router = APIRouter(prefix="/api/instances", tags=["diagnostics"])


@router.post("/{iid}/diagnostics")
async def run_diagnostics(iid: str, s: SessionDep) -> dict[str, Any]:
    inst = s.get(IntegrationServerInstance, iid)
    if inst is None:
        raise HTTPException(404, "Instance not found")
    cfg = inst.scan_config or {}
    result = await asyncio.to_thread(survey, str(cfg.get("folder_path") or ""))
    return {
        "app": get_version_info(),
        "generated_at": datetime.now(UTC).isoformat(),
        "kind": "folder_survey",
        "note": "Counts and XML element/attribute names only - no file names, asset names or contents.",
        "survey": result,
    }
