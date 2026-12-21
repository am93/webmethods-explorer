from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query

from app.api.deps import SessionDep
from app.api.schemas import MAX_LIMIT, PackageOut, PackageTicketsOut, Page, TreeOut
from app.database import repository as repo

router = APIRouter(prefix="/api/instances/{iid}/packages", tags=["packages"])


def _inst(s: SessionDep, iid: str) -> None:
    if repo.get_instance(s, iid) is None:
        raise HTTPException(404, "Instance not found")


@router.get("", response_model=Page[PackageOut])
def list_packages(
    iid: str,
    s: SessionDep,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
    ticket: Annotated[str | None, Query(max_length=64)] = None,
):
    _inst(s, iid)
    items, total = repo.list_packages(s, iid, limit, offset, ticket)
    return Page[PackageOut](items=items, total=total, limit=limit, offset=offset)


@router.get("/{name}/tree", response_model=TreeOut)
def package_tree(
    iid: str,
    name: str,
    s: SessionDep,
    path: Annotated[str, Query(max_length=1024)] = "",
    ticket: Annotated[str | None, Query(max_length=64)] = None,
):
    _inst(s, iid)
    if not repo.package_exists(s, iid, name):
        raise HTTPException(404, "Package not found")
    return TreeOut(nodes=repo.package_tree(s, iid, name, path, ticket))


@router.get("/{name}/tickets", response_model=PackageTicketsOut)
def package_tickets(iid: str, name: str, s: SessionDep):
    """Distinct change tickets of the package's entities. Takes no ``ticket`` filter on purpose:
    the package details always list all of the package's tickets."""
    _inst(s, iid)
    if not repo.package_exists(s, iid, name):
        raise HTTPException(404, "Package not found")
    return PackageTicketsOut(package=name, tickets=repo.package_tickets(s, iid, name))
