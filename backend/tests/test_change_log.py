"""Change lines in a node comment: ``YYYY-MM-DD: user: TICKET-1: text`` (the team's convention, not an IS format)."""
from __future__ import annotations

import textwrap
import time
from datetime import date
from pathlib import Path

import pytest
from sqlalchemy import select, text

from app.database.database import run_migrations
from app.database.models import Asset, AssetTicket, IntegrationServerInstance
from app.scanner.change_log import ChangeInfo, parse_change_log
from app.services.scan_service import ScanManager, default_source_factory


@pytest.mark.parametrize(
    ("src", "last", "tickets"),
    [
        (None, None, []),
        ("", None, []),
        ("just a comment", None, []),
        ("2026-01-15: jdoe: XYZ-1234: Example change description", date(2026, 1, 15), ["XYZ-1234"]),
        ("2026-01-05: a: XYZ-1: x\n2026-03-01: b: XYZ-2: y", date(2026, 3, 1), ["XYZ-1", "XYZ-2"]),
        ("2026-03-01: b: XYZ-2: y\n2026-01-05: a: XYZ-1: x", date(2026, 3, 1), ["XYZ-2", "XYZ-1"]),
        ("2026-01-05: a: xyz-1: x\n2026-01-06: b: XYZ-1: y", date(2026, 1, 6), ["XYZ-1"]),
        ("2026-02-30: a: XYZ-1: x", None, []),
        ("2026-02-30: a: XYZ-1: x\n2026-02-01: a: XYZ-2: y", date(2026, 2, 1), ["XYZ-2"]),
        ("https://x/pages/24247566481/API_get:foo: bar", None, []),
        ("2026-01-05: john.doe: XYZ-9: x", date(2026, 1, 5), ["XYZ-9"]),
        ("2026-01-05: a: AB2-7: x", date(2026, 1, 5), ["AB2-7"]),
        ("2026-01-05:a:XYZ-3:x", date(2026, 1, 5), ["XYZ-3"]),
        ("2026-01-05 : a : XYZ-3 : x", date(2026, 1, 5), ["XYZ-3"]),
        ("2026-01-05: a: XYZ-1: x\r\n2026-01-07: a: XYZ-2: y\r\n", date(2026, 1, 7), ["XYZ-1", "XYZ-2"]),
        ("  note - 2026-01-05: a: XYZ-5: x", date(2026, 1, 5), ["XYZ-5"]),
        ("12026-01-05: a: XYZ-5: x", None, []),
        ("2026-01-05: : XYZ-5: x", None, []),
        ("2026-01-05: a: XYZ: x", None, []),
        ("2026-01-05: a: 12-5: x", None, []),
        ("٢٠٢٦-٠١-٠٥: a: XYZ-5: x", None, []),  # Arabic-Indic digits in the date
        ("2026-01-05: a: XYZ-٥: x", None, []),  # ... and in the ticket number
    ],
)
def test_parse_table(src, last, tickets):
    assert parse_change_log(src) == ChangeInfo(last, tickets)


@pytest.mark.parametrize("unit", ["2026-01-01:", "a:", "2026-01-01: a: ", "2026-01-01:" + " " * 70, "A-1:" * 3])
def test_pathological_input_is_fast(unit):
    t = time.perf_counter()
    parse_change_log(unit * (1_000_000 // len(unit)))
    assert time.perf_counter() - t < 2


# ----------------------------------------------------------------------------- scan and API
HDR = '<?xml version="1.0" encoding="UTF-8"?>\n'


def _write_pkg(root: Path, comment: str) -> None:
    pkg = root / "Pkg"
    pkg.mkdir(parents=True, exist_ok=True)
    (pkg / "manifest.v3").write_text(HDR + '<Values version="2.0"><value name="enabled">yes</value></Values>')
    svc = pkg / "ns/acme/svc"
    svc.mkdir(parents=True, exist_ok=True)
    (svc / "node.ndf").write_text(
        HDR + textwrap.dedent(f"""
        <Values version="2.0">
          <value name="svc_type">flow</value>
          <value name="svc_subtype">default</value>
          <value name="node_comment">{comment}</value>
        </Values>""").lstrip()
    )
    (svc / "flow.xml").write_text('<FLOW VERSION="3.0"><SEQUENCE/></FLOW>')


async def _scan(client, root: Path):
    sf = client.app.state.session_factory
    with sf() as s, s.begin():
        iid = s.scalar(select(IntegrationServerInstance.id))
        if iid is None:
            i = IntegrationServerInstance(name="F", host="local", port=1, username="-",
                                          scan_config={"source": "folder", "folder_path": str(root)})
            s.add(i)
            s.flush()
            iid = i.id

    class _App:
        class state:  # noqa: N801
            credential_store = None

    mgr = ScanManager(sf, default_source_factory(_App()), backoff_s=0)
    await mgr.wait(await mgr.start(iid, "full", None))
    return iid


def _asset_id(client, iid):
    sf = client.app.state.session_factory
    with sf() as s:
        return s.scalar(select(Asset.id).where(Asset.instance_id == iid, Asset.name == "svc"))


async def test_scan_stores_and_api_returns_change_info_and_rescan_replaces(client, tmp_path):
    root = tmp_path / "Packages"
    _write_pkg(root, "2026-12-07: jdoe: XYZ-1234: SME&#10;2026-11-01: x: xyz-100: y")
    iid = await _scan(client, root)
    aid = _asset_id(client, iid)
    body = client.get(f"/api/assets/{aid}").json()
    assert body["last_change_date"] == "2026-12-07" and body["tickets"] == ["XYZ-100", "XYZ-1234"]
    lst = client.get(f"/api/instances/{iid}/assets").json()["items"]
    assert [a["tickets"] for a in lst if a["name"] == "svc"] == [["XYZ-100", "XYZ-1234"]]
    hit = client.get("/api/search", params={"q": "svc"}).json()["items"]
    assert hit and hit[0]["tickets"] == ["XYZ-100", "XYZ-1234"]

    _write_pkg(root, "2027-01-02: b: XYZ-5: z")
    await _scan(client, root)
    body = client.get(f"/api/assets/{aid}").json()
    assert body["last_change_date"] == "2027-01-02" and body["tickets"] == ["XYZ-5"]
    sf = client.app.state.session_factory
    with sf() as s:
        assert [t.ticket for t in s.scalars(select(AssetTicket).where(AssetTicket.asset_id == aid))] == ["XYZ-5"]

    _write_pkg(root, "no change lines")
    await _scan(client, root)
    body = client.get(f"/api/assets/{aid}").json()
    assert body["last_change_date"] is None and body["tickets"] == []


def test_migration_backfills_from_stored_descriptions(client):
    sf = client.app.state.session_factory
    with sf() as s:
        inst = IntegrationServerInstance(name="A", host="a", port=1, username="u")
        s.add(inst)
        s.flush()
        ids = []
        for n, desc, removed in (("a", "2026-05-01: u: XYZ-7: x\n2026-06-01: u: XYZ-8: y", False),
                                 ("b", "2025-01-01: u: xyz-9: x", True), ("c", "nothing", False),
                                 ("d", None, False)):
            a = Asset(instance_id=inst.id, package_name="P", qualified_name=f"x:{n}", namespace_path="x", name=n,
                      asset_type="flow", description=desc)
            if removed:
                from app.database.models import utcnow
                a.removed_at = utcnow()
            s.add(a)
            s.flush()
            ids.append(a.id)
        s.commit()
    engine = client.app.state.engine
    with engine.begin() as c:
        c.execute(text("DROP TABLE asset_ticket"))
        c.execute(text("ALTER TABLE asset DROP COLUMN last_change_date"))
        c.execute(text("UPDATE alembic_version SET version_num = '0004'"))
    run_migrations(engine)
    with sf() as s:
        rows = {(t.asset_id, t.ticket) for t in s.scalars(select(AssetTicket))}
        assert rows == {(ids[0], "XYZ-7"), (ids[0], "XYZ-8"), (ids[1], "XYZ-9")}
        dates = {a.name: a.last_change_date for a in s.scalars(select(Asset))}
        assert dates == {"a": date(2026, 6, 1), "b": date(2025, 1, 1), "c": None, "d": None}
        assert all(t.instance_id for t in s.scalars(select(AssetTicket)))


def test_migration_backfill_does_not_fire_fts_triggers_and_restores_them(client):
    sf = client.app.state.session_factory
    with sf() as s:
        inst = IntegrationServerInstance(name="A", host="a", port=1, username="u")
        s.add(inst)
        s.flush()
        for i in range(30):
            s.add(Asset(instance_id=inst.id, package_name="P", qualified_name=f"x:n{i}", namespace_path="x",
                        name=f"n{i}", asset_type="flow", description=f"2026-05-0{i % 9 + 1}: u: XYZ-{i}: x"))
        s.commit()
    engine = client.app.state.engine
    with engine.connect() as c:
        fts_tables = [t for t in ("asset_fts", "asset_fts_trigram")
                      if c.execute(text("SELECT 1 FROM sqlite_master WHERE name = :n"), {"n": t}).first()]
    trigger_sql = "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'asset_fts%' ORDER BY name"

    def snapshot(c):
        return [c.execute(text(f"SELECT count(*), sum(length(block)) FROM {t}_data")).one() for t in fts_tables]

    with engine.begin() as c:
        c.execute(text("DROP TABLE asset_ticket"))
        c.execute(text("ALTER TABLE asset DROP COLUMN last_change_date"))
        c.execute(text("UPDATE alembic_version SET version_num = '0004'"))
        triggers_before = c.execute(text(trigger_sql)).all()
        fts_before = snapshot(c)
    assert any(name.endswith("_au") for name, _ in triggers_before)
    run_migrations(engine)
    with engine.begin() as c:
        # the backfill updated every row, yet the FTS index was not rewritten (its triggers were off meanwhile)
        assert c.execute(text("SELECT count(*) FROM asset WHERE last_change_date IS NOT NULL")).scalar() == 30
        assert snapshot(c) == fts_before
        # the update triggers are back, identical, and still keep the index in step
        assert c.execute(text(trigger_sql)).all() == triggers_before
        c.execute(text("UPDATE asset SET name = 'zzrenamedzz' WHERE name = 'n3'"))
        for t in fts_tables:
            hits = c.execute(text(f"SELECT count(*) FROM {t} WHERE {t} MATCH 'zzrenamedzz'")).scalar()
            assert hits == 1, t
            c.execute(text(f"INSERT INTO {t}({t}) VALUES ('integrity-check')"))


def test_migration_restores_fts_triggers_when_backfill_fails(client, monkeypatch):
    import app.scanner.change_log as change_log

    sf = client.app.state.session_factory
    with sf() as s:
        inst = IntegrationServerInstance(name="A", host="a", port=1, username="u")
        s.add(inst)
        s.flush()
        s.add(Asset(instance_id=inst.id, package_name="P", qualified_name="x:a", namespace_path="x", name="a",
                    asset_type="flow", description="2026-05-01: u: XYZ-1: x"))
        s.commit()
    engine = client.app.state.engine
    trigger_sql = "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'asset_fts%' ORDER BY name"
    with engine.begin() as c:
        c.execute(text("DROP TABLE asset_ticket"))
        c.execute(text("ALTER TABLE asset DROP COLUMN last_change_date"))
        c.execute(text("UPDATE alembic_version SET version_num = '0004'"))
        before = c.execute(text(trigger_sql)).all()

    def boom(_desc):
        raise RuntimeError("boom")

    monkeypatch.setattr(change_log, "parse_change_log", boom)
    with pytest.raises(RuntimeError, match="boom"):
        run_migrations(engine)
    with engine.connect() as c:
        assert c.execute(text(trigger_sql)).all() == before
