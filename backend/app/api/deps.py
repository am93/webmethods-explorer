"""Shared FastAPI dependencies for the inventory API."""
from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Annotated, Protocol

from fastapi import Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.services.credentials import CredentialStore, KeyringCredentialStore


def get_session(request: Request) -> Iterator[Session]:
    with request.app.state.session_factory() as session:
        yield session


def get_credential_store(request: Request) -> CredentialStore:
    store = getattr(request.app.state, "credential_store", None)
    if store is None:
        store = KeyringCredentialStore()
        request.app.state.credential_store = store
    return store


@dataclass
class ConnectionTarget:
    host: str
    port: int
    protocol: str
    username: str
    verify_tls: bool
    timeout_s: int
    ca_bundle_path: str | None = None
    password: str | None = field(default=None, repr=False)


class TestStep(BaseModel):
    __test__ = False
    name: str
    ok: bool
    detail: str = ""


class TestResult(BaseModel):
    __test__ = False
    ok: bool
    steps: list[TestStep] = Field(default_factory=list)
    server_version: str | None = None
    error_category: str | None = None  # auth|permission|timeout|tls|network|http|other


class ConnectionTester(Protocol):
    """Implemented by the scanner connector; lead wires it via
    ``app.state.connection_tester``."""

    def test(self, target: ConnectionTarget) -> TestResult: ...


class UnavailableConnectionTester:
    def test(self, target: ConnectionTarget) -> TestResult:
        return TestResult(
            ok=False,
            steps=[TestStep(name="connector", ok=False, detail="connector not available")],
            error_category="other",
        )


def get_connection_tester(request: Request) -> ConnectionTester:
    return getattr(request.app.state, "connection_tester", None) or UnavailableConnectionTester()


SessionDep = Annotated[Session, Depends(get_session)]
CredentialStoreDep = Annotated[CredentialStore, Depends(get_credential_store)]
TesterDep = Annotated[ConnectionTester, Depends(get_connection_tester)]
