"""Dependency graph endpoints (contract: docs/API_CONTRACT.md)."""
from __future__ import annotations

from collections.abc import Iterator
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.database.models import Asset, Dependency, IntegrationServerInstance
from app.dependencies.analyzers import impact_analysis
from app.dependencies.graph_builder import build_graph, traverse_edges
from app.dependencies.schemas import (
    DependencyList,
    DependencyOut,
    DependencyPage,
    GraphRequest,
    GraphResponse,
    ImpactRequest,
    ImpactResponse,
)

router = APIRouter(prefix="/api/dependencies", tags=["dependencies"])


def get_session(request: Request) -> Iterator[Session]:
    with request.app.state.session_factory() as session:
        yield session


SessionDep = Annotated[Session, Depends(get_session)]


def _asset_or_404(session: Session, asset_id: str) -> Asset:
    asset = session.get(Asset, asset_id)
    if asset is None:
        raise HTTPException(404, "asset not found")
    return asset


def _traverse(session: Session, asset_id: str, direction: str, depth: int) -> DependencyList:
    asset = _asset_or_404(session, asset_id)
    rows, truncated = traverse_edges(session, asset.instance_id, asset_id, direction, depth)
    return DependencyList(
        items=[DependencyOut.model_validate(r) for r in rows], truncated=truncated
    )


@router.get("/assets/{asset_id}/outgoing", response_model=DependencyList)
def outgoing(
    asset_id: str, session: SessionDep, depth: Annotated[int, Query(ge=1, le=10)] = 1
) -> DependencyList:
    return _traverse(session, asset_id, "outgoing", depth)


@router.get("/assets/{asset_id}/incoming", response_model=DependencyList)
def incoming(
    asset_id: str, session: SessionDep, depth: Annotated[int, Query(ge=1, le=10)] = 1
) -> DependencyList:
    return _traverse(session, asset_id, "incoming", depth)


@router.get("/unresolved", response_model=DependencyPage)
def unresolved(
    session: SessionDep,
    instance_id: str | None = None,
    package: str | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> DependencyPage:
    conds = [Dependency.resolution_status == "unresolved"]
    if instance_id:
        conds.append(Dependency.instance_id == instance_id)
    if package:
        conds.append(Dependency.source_package == package)
    total = session.execute(select(func.count()).select_from(Dependency).where(*conds)).scalar_one()
    rows = session.execute(
        select(Dependency).where(*conds).order_by(Dependency.id).limit(limit).offset(offset)
    ).scalars()
    return DependencyPage(
        items=[DependencyOut.model_validate(r) for r in rows],
        total=total, limit=limit, offset=offset,
    )


@router.post("/graph", response_model=GraphResponse)
def graph(body: GraphRequest, session: SessionDep) -> GraphResponse:
    if session.get(IntegrationServerInstance, body.instance_id) is None:
        raise HTTPException(404, "instance not found")
    return build_graph(session, body)


@router.post("/impact", response_model=ImpactResponse)
def impact(body: ImpactRequest, session: SessionDep) -> ImpactResponse:
    return impact_analysis(session, body.asset_ids, body.max_depth, body.max_nodes)
