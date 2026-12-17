"""Import Integration Server definitions from a config/instances.yaml-style file.

Passwords are never read from the file: a plaintext ``password`` key is rejected and the
secret is referenced via ``password_env`` (stored as ``env:<VAR>``). Instances are upserted
by name. This is never invoked automatically.
"""
from __future__ import annotations

import logging
import os
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import InstanceIn
from app.database.models import IntegrationServerInstance
from app.services.credentials import CredentialStore, env_ref

log = logging.getLogger("wm_explorer.instance_import")

_ALLOWED = {
    "name", "host", "port", "protocol", "username", "verify_tls", "ca_bundle_path",
    "timeout_s", "scan_config", "password_env",
}


@dataclass
class ImportResult:
    created: list[str] = field(default_factory=list)
    updated: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def _parse(path: Path) -> list[Any]:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    if data is None:
        return []
    items = data.get("instances") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise ValueError("expected a top-level 'instances' list")
    return items


def import_instances_file(
    session_factory: Callable[[], Session], path: Path | str, credential_store: CredentialStore
) -> ImportResult:
    result = ImportResult()
    path = Path(path)
    try:
        items = _parse(path)
    except (OSError, ValueError, yaml.YAMLError) as exc:
        result.errors.append(f"{path.name}: cannot read instances file ({type(exc).__name__})")
        return result

    seen: set[str] = set()
    stale_refs: list[str] = []
    with session_factory() as s:
        for idx, raw in enumerate(items, 1):
            label = f"entry {idx}"
            if not isinstance(raw, dict):
                result.errors.append(f"{label}: must be a mapping")
                continue
            label = f"entry {idx} ({raw.get('name')})"
            if "password" in raw:
                result.errors.append(f"{label}: plaintext 'password' is not allowed; use password_env")
                continue
            unknown = sorted(set(raw) - _ALLOWED)
            if unknown:
                result.errors.append(f"{label}: unknown keys {unknown}")
                continue
            body = {k: v for k, v in raw.items() if k != "password_env"}
            body["credential_env"] = raw.get("password_env")
            try:
                data = InstanceIn.model_validate(body)
            except ValidationError as exc:
                bad = ", ".join(str(e["loc"][0]) if e["loc"] else "?" for e in exc.errors())
                result.errors.append(f"{label}: invalid field(s): {bad}")
                continue
            if data.name in seen:
                result.errors.append(f"{label}: duplicate name in file")
                continue
            seen.add(data.name)

            inst = s.scalars(
                select(IntegrationServerInstance).where(IntegrationServerInstance.name == data.name)
            ).first()
            is_new = inst is None
            if inst is None:
                inst = IntegrationServerInstance(name=data.name)
                s.add(inst)
            inst.host, inst.port, inst.protocol = data.host, data.port, data.protocol
            inst.username, inst.verify_tls = data.username, data.verify_tls
            inst.ca_bundle_path, inst.timeout_s = data.ca_bundle_path, data.timeout_s
            inst.scan_config = data.scan_config
            if data.credential_env:
                new_ref = env_ref(data.credential_env)
                if inst.credential_ref and inst.credential_ref != new_ref:
                    stale_refs.append(inst.credential_ref)
                inst.credential_ref = new_ref
                if not os.environ.get(data.credential_env):
                    result.warnings.append(
                        f"{data.name}: environment variable {data.credential_env} is not set"
                    )
            (result.created if is_new else result.updated).append(data.name)
        s.commit()
    for ref in stale_refs:
        credential_store.delete(ref)
    log.info("Imported instances: %d created, %d updated, %d errors",
             len(result.created), len(result.updated), len(result.errors))
    return result
