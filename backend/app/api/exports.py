from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse

from app.api.deps import SessionDep
from app.database.models import IntegrationServerInstance
from app.dependencies.graph_builder import build_graph
from app.dependencies.schemas import GraphRequest
from app.services import export_service as svc

router = APIRouter(prefix="/api/export", tags=["export"])

_FILE_RE = re.compile(r"^(packages|assets|dependencies|unresolved|scans)\.(csv|json)$")


def _disposition(filename: str) -> dict[str, str]:
    return {"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"}


@router.post("/graph")
def export_graph(
    body: GraphRequest, s: SessionDep, format: Annotated[Literal["json", "graphml"], Query()] = "json"
):
    if not svc.instance_exists(s, body.instance_id):
        raise HTTPException(404, "Instance not found")
    graph = build_graph(s, body)
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    name = svc.safe_filename("graph", body.level, stamp) + f".{format}"
    if format == "graphml":
        return Response(svc.graph_to_graphml(graph), media_type="application/graphml+xml",
                        headers=_disposition(name))
    return Response(graph.model_dump_json(), media_type="application/json",
                    headers=_disposition(name))


@router.get("/{filename}")
def export_dataset(
    filename: str, request: Request, s: SessionDep, instance_id: str | None = None
):
    m = _FILE_RE.match(filename)
    if not m:
        raise HTTPException(404, "Unknown export")
    dataset, fmt = m.groups()
    parts = [dataset]
    if instance_id:
        inst = s.get(IntegrationServerInstance, instance_id)
        if inst is None:
            raise HTTPException(404, "Instance not found")
        parts.append(inst.name)
    parts.append(datetime.now(UTC).strftime("%Y%m%d-%H%M%S"))
    name = svc.safe_filename(*parts) + f".{fmt}"
    sf = request.app.state.session_factory
    if fmt == "csv":
        gen = svc.stream_csv(sf, dataset, instance_id)
        media = "text/csv; charset=utf-8"
    else:
        gen = svc.stream_json(sf, dataset, instance_id)
        media = "application/json"
    return StreamingResponse(gen, media_type=media, headers=_disposition(name))
