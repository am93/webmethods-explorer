from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.api.assets import with_tickets
from app.api.deps import SessionDep
from app.api.schemas import MAX_LIMIT, AssetOut, Page
from app.database import repository as repo

router = APIRouter(prefix="/api", tags=["search"])


@router.get("/search", response_model=Page[AssetOut])
def search(
    s: SessionDep,
    q: Annotated[str, Query(max_length=500)] = "",
    instance_id: str | None = None,
    package: str | None = None,
    type: str | None = None,
    deprecated: bool | None = None,
    extraction_status: str | None = None,
    ticket: Annotated[str | None, Query(max_length=64)] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    items, total = repo.search_assets(
        s,
        repo.SearchParams(
            q=q, instance_id=instance_id, package=package, type=type, deprecated=deprecated,
            extraction_status=extraction_status, ticket=ticket, limit=limit, offset=offset,
        ),
    )  # fmt: skip
    return Page[AssetOut](
        items=with_tickets(s, items), total=total, limit=limit, offset=offset
    )
