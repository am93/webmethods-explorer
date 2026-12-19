from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field, StringConstraints

from app.api.deps import SessionDep
from app.api.release_check_schemas import ReleaseCheckOut
from app.database import repository as repo
from app.services import release_check as svc

router = APIRouter(prefix="/api/instances/{iid}", tags=["release-check"])


class PoolTicketOut(BaseModel):
    ticket: str
    asset_count: int
    package_count: int


class PoolOut(BaseModel):
    tickets: list[PoolTicketOut]
    total: int
    max_tickets: int = svc.MAX_POOL


class PoolIn(BaseModel):
    # Entries are validated by the service so that the message can name the first bad one; the length cap only
    # bounds the request (a ticket is far shorter).
    tickets: Annotated[list[Annotated[str, StringConstraints(max_length=200)]], Field(max_length=2000)]


def _inst(s: SessionDep, iid: str) -> None:
    if repo.get_instance(s, iid) is None:
        raise HTTPException(404, "Instance not found")


def _out(s: SessionDep, iid: str) -> PoolOut:
    items = svc.pool_tickets_with_counts(s, iid)
    return PoolOut(tickets=[PoolTicketOut(**i) for i in items], total=len(items))


@router.get("/ticket-pool", response_model=PoolOut)
def get_pool(iid: str, s: SessionDep):
    _inst(s, iid)
    return _out(s, iid)


@router.put("/ticket-pool", response_model=PoolOut)
def replace_pool(iid: str, body: PoolIn, s: SessionDep):
    _inst(s, iid)
    try:
        svc.replace_pool(s, iid, body.tickets)
    except svc.PoolError as e:
        raise HTTPException(422, str(e)) from e
    return _out(s, iid)


@router.post("/ticket-pool", response_model=PoolOut)
def add_to_pool(iid: str, body: PoolIn, s: SessionDep):
    _inst(s, iid)
    try:
        svc.add_to_pool(s, iid, body.tickets)
    except svc.PoolError as e:
        raise HTTPException(422, str(e)) from e
    return _out(s, iid)


@router.delete("/ticket-pool/{ticket}", status_code=204)
def remove_from_pool(iid: str, ticket: str, s: SessionDep):
    _inst(s, iid)
    svc.remove_from_pool(s, iid, ticket[:64])
    return Response(status_code=204)


@router.get("/release-check", response_model=ReleaseCheckOut)
def release_check(iid: str, s: SessionDep, ticket: Annotated[str, Query(max_length=200)]):
    """Does the new ticket touch the packages/entities of the pool? Read-only."""
    t = svc.normalize_valid(ticket)
    if t is None:
        raise HTTPException(422, "Invalid ticket: expected letters, a dash and digits, e.g. XYZ-1234")
    _inst(s, iid)
    return svc.release_check(s, iid, t)
