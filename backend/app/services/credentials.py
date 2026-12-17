"""Credential storage. Passwords never go into SQLite; the DB keeps only a reference.

Reference formats stored in ``integration_server_instance.credential_ref``:
  ``keyring:<key>``  secret held in the OS credential store
  ``env:<VAR>``      secret supplied by the named environment variable (read-only)
"""
from __future__ import annotations

import os
from typing import Protocol

SERVICE_NAME = "wm-explorer"


class CredentialError(Exception):
    pass


class CredentialStore(Protocol):
    def available(self) -> bool: ...
    def store(self, key: str, password: str) -> str:
        """Persist the secret, return the credential_ref to save."""
        ...
    def resolve(self, ref: str | None) -> str | None: ...
    def delete(self, ref: str | None) -> None: ...


def env_ref(var: str) -> str:
    return f"env:{var}"


class KeyringCredentialStore:
    """OS keyring (keyring package) with env-var reference fallback for reads."""

    def __init__(self) -> None:
        try:
            import keyring  # noqa: PLC0415
            from keyring.backends.fail import Keyring as FailKeyring  # noqa: PLC0415

            self._kr = keyring
            self._ok = not isinstance(keyring.get_keyring(), FailKeyring)
        except Exception:  # noqa: BLE001 - keyring missing or broken backend
            self._kr = None
            self._ok = False

    def available(self) -> bool:
        return self._ok

    def store(self, key: str, password: str) -> str:
        if not self._ok:
            raise CredentialError(
                "No OS keyring available; supply the password via an environment "
                "variable and set credential_env instead."
            )
        try:
            self._kr.set_password(SERVICE_NAME, key, password)
        except Exception as exc:  # noqa: BLE001
            raise CredentialError(f"Could not store credential: {type(exc).__name__}") from exc
        return f"keyring:{key}"

    def resolve(self, ref: str | None) -> str | None:
        if not ref:
            return None
        if ref.startswith("env:"):
            return os.environ.get(ref[4:])
        if ref.startswith("keyring:") and self._ok:
            try:
                return self._kr.get_password(SERVICE_NAME, ref[8:])
            except Exception:  # noqa: BLE001
                return None
        return None

    def delete(self, ref: str | None) -> None:
        if ref and ref.startswith("keyring:") and self._ok:
            try:
                self._kr.delete_password(SERVICE_NAME, ref[8:])
            except Exception:  # noqa: BLE001 - already gone
                pass


class InMemoryCredentialStore:
    """Test double; also usable where no keyring exists."""

    def __init__(self, available: bool = True) -> None:
        self._available = available
        self.secrets: dict[str, str] = {}

    def available(self) -> bool:
        return self._available

    def store(self, key: str, password: str) -> str:
        if not self._available:
            raise CredentialError("No credential store available")
        self.secrets[key] = password
        return f"keyring:{key}"

    def resolve(self, ref: str | None) -> str | None:
        if not ref:
            return None
        if ref.startswith("env:"):
            return os.environ.get(ref[4:])
        return self.secrets.get(ref[8:]) if ref.startswith("keyring:") else None

    def delete(self, ref: str | None) -> None:
        if ref and ref.startswith("keyring:"):
            self.secrets.pop(ref[8:], None)
