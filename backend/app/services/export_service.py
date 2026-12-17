"""Streaming CSV/JSON exports and graph export (JSON / GraphML)."""
from __future__ import annotations

import csv
import io
import json
import re
import xml.etree.ElementTree as ET  # noqa: S405 - only used to build, never parse
from collections.abc import Callable, Iterator
from datetime import date, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.models import (
    Asset,
    Dependency,
    IntegrationServerInstance,
    Package,
    Scan,
)
from app.dependencies.schemas import GraphResponse

PAGE = 1000

DATASETS: dict[str, tuple[type, list[str]]] = {
    "packages": (Package, [
        "id", "instance_id", "name", "version", "enabled", "description",
        "first_seen_at", "last_scanned_at", "removed_at"]),
    "assets": (Asset, [
        "id", "instance_id", "package_name", "qualified_name", "namespace_path", "name",
        "asset_type", "subtype", "display_name", "description", "visibility", "deprecated",
        "version", "tags", "checksum", "first_discovered_at", "last_scanned_at",
        "last_modified_at", "extraction_status", "extraction_error", "references_error",
        "dependents_error", "removed_at"]),
    "dependencies": (Dependency, [
        "id", "instance_id", "source_asset_id", "target_asset_id", "source_package",
        "target_package", "target_ref", "relationship_type", "discovery_method",
        "evidence_source", "confidence", "resolution_status", "extracted_at", "evidence"]),
    "unresolved": (Dependency, [
        "id", "instance_id", "source_asset_id", "source_package", "target_ref",
        "relationship_type", "discovery_method", "evidence_source", "confidence",
        "resolution_status", "extracted_at", "evidence"]),
    "scans": (Scan, [
        "id", "instance_id", "kind", "status", "complete", "target_package", "started_at",
        "ended_at", "packages_scanned", "assets_discovered", "assets_updated",
        "assets_unchanged", "assets_removed", "dependencies_discovered",
        "unresolved_references", "extraction_errors", "api_errors"]),
}


def csv_safe(value: Any) -> Any:
    """Neutralise spreadsheet formula injection (also leading tab/CR)."""
    if isinstance(value, str) and value and (value[0] in "=+-@\t\r"):
        return "'" + value
    return value


def _plain(v: Any) -> Any:
    if isinstance(v, (datetime, date)):
        return v.isoformat()
    return v


def _csv_cell(v: Any) -> Any:
    v = _plain(v)
    if isinstance(v, (dict, list)):
        v = json.dumps(v, ensure_ascii=False, sort_keys=True)
    if v is None:
        return ""
    return csv_safe(v)


def _rows(session: Session, dataset: str, instance_id: str | None) -> Iterator[dict[str, Any]]:
    model, cols = DATASETS[dataset]
    last = None
    while True:
        stmt = select(model).order_by(model.id).limit(PAGE)
        if instance_id:
            stmt = stmt.where(model.instance_id == instance_id)
        if dataset == "unresolved":
            stmt = stmt.where(Dependency.target_asset_id.is_(None))
        if last is not None:
            stmt = stmt.where(model.id > last)
        batch = list(session.execute(stmt).scalars())
        if not batch:
            return
        for obj in batch:
            yield {c: getattr(obj, c) for c in cols}
        last = batch[-1].id
        session.expunge_all()


def stream_csv(session_factory: Callable[[], Session], dataset: str,
               instance_id: str | None) -> Iterator[str]:
    cols = DATASETS[dataset][1]
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(cols)
    yield "﻿" + buf.getvalue()  # BOM so Excel detects UTF-8
    with session_factory() as s:
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator="\r\n")
        n = 0
        for row in _rows(s, dataset, instance_id):
            w.writerow([_csv_cell(row[c]) for c in cols])
            n += 1
            if n % 200 == 0:
                yield buf.getvalue()
                buf.seek(0)
                buf.truncate(0)
        if buf.tell():
            yield buf.getvalue()


def stream_json(session_factory: Callable[[], Session], dataset: str,
                instance_id: str | None) -> Iterator[str]:
    yield "["
    first = True
    with session_factory() as s:
        for row in _rows(s, dataset, instance_id):
            yield ("" if first else ",") + "\n" + json.dumps(
                {k: _plain(v) for k, v in row.items()}, ensure_ascii=False)
            first = False
    yield "\n]\n"


def instance_exists(session: Session, instance_id: str) -> bool:
    return session.get(IntegrationServerInstance, instance_id) is not None


_SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")


def safe_filename(*parts: str) -> str:
    return "-".join(p for p in (_SAFE_NAME.sub("_", x).strip("._") for x in parts) if p)


# ------------------------------------------------------------------ graph export

_BAD_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff￾￿]")


def _x(v: Any) -> str:
    return _BAD_XML.sub("", "" if v is None else str(v))


_NODE_KEYS = [("kind", "string"), ("label", "string"), ("package", "string"),
              ("asset_type", "string"), ("asset_id", "string"), ("expandable", "boolean"),
              ("expanded", "boolean"), ("extraction_status", "string"), ("coverage", "double")]
_EDGE_KEYS = [("relationship_type", "string"), ("confidence", "string"),
              ("resolution_status", "string"), ("discovery_methods", "string"),
              ("count", "int"), ("has_error", "boolean")]


def graph_to_graphml(g: GraphResponse) -> bytes:
    root = ET.Element("graphml", xmlns="http://graphml.graphdrawing.org/xmlns")
    for prefix, keys, domain in (("n", _NODE_KEYS, "node"), ("e", _EDGE_KEYS, "edge")):
        for name, typ in keys:
            ET.SubElement(root, "key", id=f"{prefix}_{name}", **{
                "for": domain, "attr.name": name, "attr.type": typ})
    gr = ET.SubElement(root, "graph", id="G", edgedefault="directed")
    for n in g.nodes:
        el = ET.SubElement(gr, "node", id=_x(n.id))
        for name, _t in _NODE_KEYS:
            val = getattr(n, name)
            if val is not None:
                ET.SubElement(el, "data", key=f"n_{name}").text = _x(
                    str(val).lower() if isinstance(val, bool) else val)
    for e in g.edges:
        el = ET.SubElement(gr, "edge", id=_x(e.id), source=_x(e.source), target=_x(e.target))
        vals = e.model_dump()
        vals["discovery_methods"] = ",".join(e.discovery_methods)
        for name, _t in _EDGE_KEYS:
            val = vals[name]
            ET.SubElement(el, "data", key=f"e_{name}").text = _x(
                str(val).lower() if isinstance(val, bool) else val)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)
