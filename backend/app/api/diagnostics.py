"""Connection diagnostics: what does the Integration Server really answer?

Sends each read-only discovery GET once and returns status, timing, response *structure* and a
short body excerpt (credentials scrubbed) so unverified API assumptions can be corrected from real data.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import SecretStr

from app.api.deps import CredentialStoreDep, SessionDep
from app.database.models import IntegrationServerInstance
from app.scanner.folder_source import survey
from app.scanner.is_connector import ISConnector, ISConnectorConfig
from app.version import get_version_info

log = logging.getLogger("wm_explorer.diagnostics")
router = APIRouter(prefix="/api/instances", tags=["diagnostics"])


@router.post("/{iid}/diagnostics")
async def run_diagnostics(
    iid: str, request: Request, s: SessionDep, store: CredentialStoreDep
) -> dict[str, Any]:
    inst = s.get(IntegrationServerInstance, iid)
    if inst is None:
        raise HTTPException(404, "Instance not found")
    cfg = inst.scan_config or {}
    if cfg.get("source") == "folder":
        # Structure-only survey of the local folder (no names, no contents): safe to share.
        result = await asyncio.to_thread(survey, str(cfg.get("folder_path") or ""))
        return {
            "app": get_version_info(),
            "generated_at": datetime.now(UTC).isoformat(),
            "kind": "folder_survey",
            "note": "Counts and XML element/attribute names only - no file names, asset names or contents.",
            "survey": result,
        }
    password = store.resolve(inst.credential_ref)
    if not password:
        raise HTTPException(409, "No password available for this instance (credential store / env variable)")
    config = ISConnectorConfig(
        host=inst.host, port=inst.port, protocol=inst.protocol, username=inst.username,
        password=SecretStr(password), verify_tls=inst.verify_tls, ca_bundle_path=inst.ca_bundle_path,
        timeout_s=float(inst.timeout_s), max_retries=0,
    )
    factory = getattr(request.app.state, "connector_factory", None) or ISConnector
    try:
        async with factory(config) as conn:
            probes = await conn.diagnose()
    except Exception as exc:  # noqa: BLE001 - never leak details that might hold secrets
        log.warning("diagnostics crashed: %s", type(exc).__name__)
        raise HTTPException(500, f"Diagnostics failed: {type(exc).__name__}") from None
    return {
        "app": get_version_info(),
        "generated_at": datetime.now(UTC).isoformat(),
        "protocol": inst.protocol,
        "verify_tls": inst.verify_tls,
        "note": "Contains short excerpts of server responses (e.g. package names). Review before sharing.",
        "probes": probes,
    }
