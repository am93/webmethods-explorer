"""Shared FastAPI dependencies for the inventory API."""
from __future__ import annotations

from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session


def get_session(request: Request) -> Iterator[Session]:
    with request.app.state.session_factory() as session:
        yield session


class TestStep(BaseModel):
    __test__ = False
    name: str
    ok: bool
    detail: str = ""


class TestResult(BaseModel):
    __test__ = False
    ok: bool
    steps: list[TestStep] = Field(default_factory=list)
    error_category: str | None = None


SessionDep = Annotated[Session, Depends(get_session)]
