"""Impact analysis: transitive INCOMING dependents (who breaks if X changes)."""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.models import Asset, Dependency
from app.dependencies.schemas import AssetLite, ImpactLevel, ImpactResponse

CHUNK = 500


def impact_analysis(
    session: Session, asset_ids: list[str], max_depth: int = 5, max_nodes: int = 500
) -> ImpactResponse:
    seeds = {
        a.id: a
        for a in session.execute(
            select(Asset).where(Asset.id.in_(list(set(asset_ids))), Asset.removed_at.is_(None))
        ).scalars()
    }
    instances = {a.instance_id for a in seeds.values()}
    visited = set(seeds)
    frontier = list(seeds)
    levels: list[ImpactLevel] = []
    found: list[str] = []
    truncated = False

    for depth in range(1, max_depth + 1):
        if not frontier or truncated:
            break
        consumers: dict[str, None] = {}
        for i in range(0, len(frontier), CHUNK):
            stmt = (
                select(Dependency.source_asset_id)
                .where(
                    Dependency.instance_id.in_(instances),
                    Dependency.target_asset_id.in_(frontier[i : i + CHUNK]),
                )
                .distinct()
                .order_by(Dependency.source_asset_id)
            )
            for sid in session.execute(stmt).scalars():
                if sid not in visited:
                    consumers[sid] = None
        level: list[str] = []
        for sid in consumers:
            if len(found) >= max_nodes:
                truncated = True
                break
            visited.add(sid)
            found.append(sid)
            level.append(sid)
        if level:
            levels.append(ImpactLevel(depth=depth, asset_ids=level))
        frontier = level

    # Cut-off by depth with more dependents still pending counts as truncated too.
    if not truncated and frontier and max_depth >= 1 and levels and levels[-1].depth == max_depth:
        more = session.execute(
            select(Dependency.id)
            .where(
                Dependency.instance_id.in_(instances),
                Dependency.target_asset_id.in_(frontier[:CHUNK]),
                Dependency.source_asset_id.not_in(visited),
            )
            .limit(1)
        ).first()
        truncated = more is not None

    assets: list[Asset] = []
    for i in range(0, len(found), CHUNK):
        assets.extend(
            session.execute(select(Asset).where(Asset.id.in_(found[i : i + CHUNK]))).scalars()
        )
    order = {aid: n for n, aid in enumerate(found)}
    assets.sort(key=lambda a: order[a.id])
    return ImpactResponse(
        levels=levels,
        assets=[AssetLite.model_validate(a) for a in assets],
        truncated=truncated,
    )
