from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, HTTPException, Query

from app.api.deps import SessionDep
from app.api.schemas import MAX_LIMIT, AssetDetail, AssetOut, AssetTypeCount, Page
from app.database import repository as repo

router = APIRouter(prefix="/api", tags=["assets"])


def with_tickets(s: SessionDep, assets: list) -> list[AssetOut]:
    """AssetOut for a page of assets; their tickets are loaded in one batch."""
    by = repo.tickets_by_asset(s, [a.id for a in assets])
    out = [AssetOut.model_validate(a) for a in assets]
    for o in out:
        o.tickets = by.get(o.id, [])
    return out


def _inst(s: SessionDep, iid: str) -> None:
    if repo.get_instance(s, iid) is None:
        raise HTTPException(404, "Instance not found")


@router.get("/assets/{asset_id}", response_model=AssetDetail)
def get_asset(asset_id: str, s: SessionDep):
    a = repo.get_asset(s, asset_id)
    if a is None:
        raise HTTPException(404, "Asset not found")
    out = AssetDetail.model_validate(a)
    out.tickets = repo.tickets_by_asset(s, [a.id]).get(a.id, [])
    return out


@router.get("/instances/{iid}/assets", response_model=Page[AssetOut])
def list_assets(
    iid: str,
    s: SessionDep,
    package: str | None = None,
    type: str | None = None,
    with_errors: bool = False,
    ticket: Annotated[str | None, Query(max_length=64)] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    _inst(s, iid)
    items, total = repo.list_assets(s, iid, package=package, type_=type, limit=limit, offset=offset,
                                    with_errors=with_errors, ticket=ticket)
    return Page[AssetOut](
        items=with_tickets(s, items), total=total, limit=limit, offset=offset
    )


@router.get("/instances/{iid}/asset-types", response_model=list[AssetTypeCount])
def asset_types(iid: str, s: SessionDep):
    _inst(s, iid)
    return repo.asset_type_counts(s, iid)
