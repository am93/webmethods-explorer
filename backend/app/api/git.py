"""Read-only git endpoints for the "Changes" view. Plain ``def`` handlers: they run in the threadpool."""
from __future__ import annotations

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query

from app.api.deps import SessionDep
from app.api.git_schemas import ChangesOut, CommitPageOut, GitStatusOut
from app.database import repository as repo
from app.database.models import IntegrationServerInstance
from app.gitview import repo as gv
from app.services import git_changes as svc

router = APIRouter(prefix="/api/instances/{iid}/git", tags=["git"])

Rev = Annotated[str, Query(min_length=1, max_length=80)]
Text = Annotated[str | None, Query(max_length=200)]


def _inst(s: SessionDep, iid: str) -> IntegrationServerInstance:
    inst = repo.get_instance(s, iid)
    if inst is None:
        raise HTTPException(404, "Instance not found")
    return inst


def _http(exc: gv.GitViewError) -> HTTPException:
    """Not a folder instance, not a repo, unsupported, missing objects: 409. Bad revision/argument: 422."""
    if isinstance(exc, (gv.BadRevision, gv.InvalidArgument)):
        return HTTPException(422, str(exc))
    return HTTPException(409, str(exc))


@router.get("/status", response_model=GitStatusOut)
def git_status(iid: str, s: SessionDep):
    return svc.status(s, _inst(s, iid))


@router.get("/commits", response_model=CommitPageOut)
def git_commits(
    iid: str,
    s: SessionDep,
    limit: Annotated[int, Query(ge=1, le=gv.MAX_LIMIT)] = gv.DEFAULT_LIMIT,
    offset: Annotated[int, Query(ge=0)] = 0,
    after: Annotated[str | None, Query(max_length=80)] = None,
    q: Text = None,
    author: Text = None,
    since: datetime | None = None,
    until: datetime | None = None,
):
    inst = _inst(s, iid)
    try:
        return svc.commits(inst, limit=limit, offset=offset, after=after, text=q, author=author,
                           since=since, until=until)
    except gv.GitViewError as exc:
        raise _http(exc) from exc


@router.get("/changes", response_model=ChangesOut)
def git_changes(
    iid: str,
    s: SessionDep,
    to: Rev,
    from_: Annotated[str | None, Query(alias="from", min_length=1, max_length=80)] = None,
):
    inst = _inst(s, iid)
    try:
        return svc.changes(s, inst, from_, to)
    except gv.GitViewError as exc:
        raise _http(exc) from exc
