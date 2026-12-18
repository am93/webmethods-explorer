from __future__ import annotations

import logging
from pathlib import Path

from fastapi import APIRouter, HTTPException, Response
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import (
    ConnectionTarget,
    CredentialStoreDep,
    SessionDep,
    TesterDep,
    TestResult,
)
from app.api.schemas import InstanceIn, InstanceOut
from app.database import repository as repo
from app.database.models import IntegrationServerInstance
from app.scanner.folder_source import FolderInventorySource
from app.scanner.inventory_source import SourceError
from app.services.credentials import CredentialError, CredentialStore, env_ref

log = logging.getLogger("wm_explorer.instances")
router = APIRouter(prefix="/api/instances", tags=["instances"])


def _out(i: IntegrationServerInstance) -> InstanceOut:
    return InstanceOut(
        id=i.id, name=i.name, host=i.host, port=i.port, protocol=i.protocol,
        username=i.username, has_credentials=bool(i.credential_ref), verify_tls=i.verify_tls,
        ca_bundle_path=i.ca_bundle_path, timeout_s=i.timeout_s, scan_config=i.scan_config or {},
        created_at=i.created_at, updated_at=i.updated_at,
    )  # fmt: skip


def _require(s: Session, iid: str) -> IntegrationServerInstance:
    inst = repo.get_instance(s, iid)
    if inst is None:
        raise HTTPException(404, "Instance not found")
    return inst


def _apply(inst: IntegrationServerInstance, body: InstanceIn) -> None:
    inst.name = body.name
    inst.host = body.host
    inst.port = body.port
    inst.protocol = body.protocol
    inst.username = body.username
    inst.verify_tls = body.verify_tls
    inst.ca_bundle_path = body.ca_bundle_path
    inst.timeout_s = body.timeout_s
    inst.scan_config = body.scan_config


def _set_credentials(inst, body: InstanceIn, store: CredentialStore) -> str | None:
    """Returns the previous ref if it was replaced (caller deletes it after commit)."""
    old = inst.credential_ref
    if body.password:
        try:
            inst.credential_ref = store.store(inst.id, body.password)
        except CredentialError as exc:
            raise HTTPException(503, str(exc)) from None
    elif body.credential_env:
        inst.credential_ref = env_ref(body.credential_env)
    else:
        return None
    return old if old != inst.credential_ref else None


@router.get("", response_model=list[InstanceOut])
def list_instances(s: SessionDep):
    return [_out(i) for i in repo.list_instances(s)]


def _check_folder(body: InstanceIn) -> None:
    cfg = body.scan_config or {}
    if cfg.get("source") == "folder":
        path = Path(str(cfg.get("folder_path") or "")).expanduser()
        if not path.is_absolute() or not path.is_dir():
            raise HTTPException(422, f"Folder not found or not a directory (use an absolute path): {path}")


@router.post("", response_model=InstanceOut, status_code=201)
def create_instance(
    body: InstanceIn,
    s: SessionDep,
    store: CredentialStoreDep,
):
    _check_folder(body)
    if repo.instance_name_taken(s, body.name):
        raise HTTPException(409, "An instance with this name already exists")
    inst = IntegrationServerInstance()
    _apply(inst, body)
    s.add(inst)
    s.flush()  # assigns id used as keyring key
    _set_credentials(inst, body, store)
    try:
        s.commit()
    except IntegrityError:
        s.rollback()
        store.delete(inst.credential_ref)
        raise HTTPException(409, "An instance with this name already exists") from None
    log.info("Created instance %s (%s)", inst.name, inst.id)
    return _out(inst)


@router.get("/{iid}", response_model=InstanceOut)
def get_instance(iid: str, s: SessionDep):
    return _out(_require(s, iid))


@router.put("/{iid}", response_model=InstanceOut)
def update_instance(
    iid: str,
    body: InstanceIn,
    s: SessionDep,
    store: CredentialStoreDep,
):
    inst = _require(s, iid)
    _check_folder(body)
    if repo.instance_name_taken(s, body.name, exclude_id=iid):
        raise HTTPException(409, "An instance with this name already exists")
    _apply(inst, body)
    stale = _set_credentials(inst, body, store)
    s.commit()
    if stale:
        store.delete(stale)
    return _out(inst)


@router.delete("/{iid}", status_code=204)
def delete_instance(
    iid: str,
    s: SessionDep,
    store: CredentialStoreDep,
):
    inst = _require(s, iid)
    ref = inst.credential_ref
    s.delete(inst)
    s.commit()
    store.delete(ref)
    return Response(status_code=204)


@router.post("/{iid}/test", response_model=TestResult)
def test_instance(
    iid: str,
    s: SessionDep,
    store: CredentialStoreDep,
    tester: TesterDep,
):
    inst = _require(s, iid)
    if (inst.scan_config or {}).get("source") == "folder":
        return _test_folder(str((inst.scan_config or {}).get("folder_path") or ""))
    target = ConnectionTarget(
        host=inst.host, port=inst.port, protocol=inst.protocol, username=inst.username,
        verify_tls=inst.verify_tls, timeout_s=inst.timeout_s, ca_bundle_path=inst.ca_bundle_path,
        password=store.resolve(inst.credential_ref),
    )  # fmt: skip
    try:
        return tester.test(target)
    except Exception as exc:  # noqa: BLE001 - tester bugs must not 500 or leak secrets
        log.warning("Connection test failed for %s: %s", inst.id, type(exc).__name__)
        return TestResult(ok=False, error_category="other",
                          steps=[{"name": "connector", "ok": False, "detail": type(exc).__name__}])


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
