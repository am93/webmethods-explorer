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
from app.database.repository import normalize_ticket
from app.scanner.change_log import MAX_FREE_TICKETS, ChangeInfo, _parse_strict, parse_change_log
from app.services.release_check import validate_tickets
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
def test_strict_parse_table(src, last, tickets):
    """The well-formed-line parser, unchanged by the free-form search (see test_parse_table for the combined one)."""
    assert _parse_strict(src) == ChangeInfo(last, tickets)


@pytest.mark.parametrize("unit", ["2026-01-01:", "a:", "2026-01-01: a: ", "2026-01-01:" + " " * 70, "A-1:" * 3])
def test_pathological_input_is_fast(unit):
    t = time.perf_counter()
    parse_change_log(unit * (1_000_000 // len(unit)))
    assert time.perf_counter() - t < 2


# ----------------------------------------------------------------------------- free-form tickets
D = date(2026, 1, 15)
STRICT = "2026-01-15: jdoe: XYZ-1234: x"


@pytest.mark.parametrize(
    ("src", "last", "tickets"),
    [
        # well-formed lines behave as before
        (STRICT, D, ["XYZ-1234"]),
        ("2026-01-05: a: AB2-7: x", date(2026, 1, 5), ["AB2-7"]),
        ("2026-01-05: a: abcd-123456789: x", date(2026, 1, 5), ["ABCD-123456789"]),  # strict shape is wider
        # strict tickets first, then free-form ones in order of appearance
        (STRICT + " also TSK-1 and XYZ-1234\nsee TSK-2", D, ["XYZ-1234", "TSK-1", "TSK-2"]),
        ("TSK-9 first\n" + STRICT, D, ["XYZ-1234", "TSK-9"]),
        # free-form only; last_date from an ISO date on a line carrying a free-form ticket
        ("Fixed TSK-1234 for release", None, ["TSK-1234"]),
        ("2026-03-01 jdoe TSK-1234 fix", date(2026, 3, 1), ["TSK-1234"]),
        ("2026-03-01 TSK-1\n2026-04-01 no ticket\n2026-02-01 TSK-2", date(2026, 3, 1), ["TSK-1", "TSK-2"]),
        ("2026-02-30 TSK-1", None, ["TSK-1"]),  # invalid date
        ("12026-01-05 TSK-1", None, ["TSK-1"]),  # date glued to a digit
        ("TSK-1 on 2026-01-01 and 2026-05-01", date(2026, 5, 1), ["TSK-1"]),
        # boundaries before
        ("ABCTSK-12", None, []),
        ("xTSK-12", None, []),
        ("_TSK-12", None, []),
        ("1TSK-12", None, []),
        ("ÉTSK-12", None, []),
        ("ÀBC-123", None, []),
        ("X-TSK-12", None, ["TSK-12"]),
        # boundaries after
        ("TSK-1234567", None, []),  # 7 digits
        ("TSK-123456", None, ["TSK-123456"]),  # 6 digits
        ("TSK-12AB", None, []),
        ("TSK-12x", None, []),
        ("TSK-12٥", None, []),  # Arabic-Indic digit after
        ("TSK-12_fix", None, ["TSK-12"]),  # an underscore after is fine (only letters/digits block)
        ("TSK-1234-5", None, ["TSK-1234"]),
        # shapes that are not tickets
        ("TSK-", None, []),
        ("TSK--1234", None, []),
        ("TSK- 1234", None, []),
        ("T SK-1234", None, []),
        ("1234-5678", None, []),
        ("AB-1234", None, []),
        ("ABCD-1234", None, []),  # 4 letters: only the strict line format accepts those
        ("tsk-1234", None, []),  # lower case: not matched by the free-form search
        ("Tsk-1234", None, []),
        ("TSK-٥", None, []),  # non-ASCII digit
        # punctuation around
        ("(TSK-1234)", None, ["TSK-1234"]),
        ("[TSK-12]", None, ["TSK-12"]),
        ("TSK-1234:", None, ["TSK-1234"]),
        ("TSK-1234.", None, ["TSK-1234"]),
        ("TSK-1234,TSK-1235", None, ["TSK-1234", "TSK-1235"]),
        ('"TSK-1";TSK-2/TSK-3', None, ["TSK-1", "TSK-2", "TSK-3"]),
        # Jira links count: users paste them
        ("see https://jira.example/browse/TSK-1234?focus=1", None, ["TSK-1234"]),
        # look-alike dashes and spaces
        ("TSK\u20131234 TSK\u20141235 TSK\u20111236 TSK\u22121237 TSK\u20121238 TSK\u20101239", None,
         ["TSK-1234", "TSK-1235", "TSK-1236", "TSK-1237", "TSK-1238", "TSK-1239"]),
        ("\u00a0TSK-1\u00a0TSK-2\u2007\ufeffTSK-3\u202f", None, ["TSK-1", "TSK-2", "TSK-3"]),
        ("TSK\u200b-1234", None, ["TSK-1234"]),  # zero-width characters are dropped, not spaces
        ("TSK-1\u200d2 TSK\u2060-3\ufeff4", None, ["TSK-12", "TSK-34"]),
        ("TSK-12\u200bTSK-3", None, []),  # ... so this is one token "TSK-12TSK-3"
        ("TSK-1\u200b\nTSK-2\u200c\r\nTSK-3", None, ["TSK-1", "TSK-2", "TSK-3"]),  # lines intact
        ("2026-01-01 TSK-1\u200b\n2026-05-01 TSK\u200b", date(2026, 1, 1), ["TSK-1"]),
        # decomposed (NFD) text behaves like composed text
        ("A\u0301TSK-12", None, []),  # = "ÁTSK-12"
        ("\u00c0TSK-12", None, []),
        ("TSK-12\u0301", None, []),
        ("TSK-12 e\u0301", None, ["TSK-12"]),
        # stop-listed prefixes (standards, encodings): never free-form tickets
        ("UTF-8", None, []),
        ("hash SHA-256, cert TLS-1.2, see ISO-9001 and RFC-2616", None, []),
        ("ISO-8601, e.g. 2020-01-01", None, []),  # no ticket on the line, so no date either
        ("ISO-8601 2020-01-01 and TSK-1 2019-01-01", date(2020, 1, 1), ["TSK-1"]),
        ("2026-01-01: a: UTF-8: x", date(2026, 1, 1), ["UTF-8"]),  # a change line still wins
        ("utf-8 Utf-8", None, []),
        ("API-2 XML-1", None, ["API-2", "XML-1"]),  # not listed: still tickets
        ("2026\u201303\u201301 TSK-1", date(2026, 3, 1), ["TSK-1"]),
        # line endings, tabs, duplicates
        ("TSK-1\r\nTSK-2\rTSK-3\n\tTSK-4\t", None, ["TSK-1", "TSK-2", "TSK-3", "TSK-4"]),
        ("TSK-1 TSK-1 TSK-01", None, ["TSK-1", "TSK-01"]),
        # entity text that the XML parser left as is: only '&', '#' and ';' around the ticket
        ("TSK-1234&#10;TSK-1235", None, ["TSK-1234", "TSK-1235"]),
        ("&amp;TSK-1&lt;", None, ["TSK-1"]),
        ("TSK&#8211;1234", None, []),  # double-encoded dash: not decoded here
        # rows of the strict table that the free-form search now also finds
        ("2026-02-30: a: XYZ-1: x", None, ["XYZ-1"]),
        ("2026-02-30: a: XYZ-1: x\n2026-02-01: a: XYZ-2: y", date(2026, 2, 1), ["XYZ-2", "XYZ-1"]),
        ("12026-01-05: a: XYZ-5: x", None, ["XYZ-5"]),
        ("2026-01-05: : XYZ-5: x", date(2026, 1, 5), ["XYZ-5"]),
        ("٢٠٢٦-٠١-٠٥: a: XYZ-5: x", None, ["XYZ-5"]),
        ("2026-01-05: a: XYZ: x", None, []),
    ],
)
def test_parse_table(src, last, tickets):
    assert parse_change_log(src) == ChangeInfo(last, tickets)


@pytest.mark.parametrize("bad", [None, "", 123, b"TSK-1", ["TSK-1"]])
def test_non_text_input_is_empty(bad):
    assert parse_change_log(bad) == ChangeInfo()


def test_long_line():
    src = "x " * 500_000 + "TSK-42" + " y" * 500_000
    assert parse_change_log(src).tickets == ["TSK-42"]


def test_free_form_tickets_are_capped_but_strict_ones_never_dropped():
    free = " ".join(f"TSK-{i}" for i in range(1000))
    assert parse_change_log(free).tickets == [f"TSK-{i}" for i in range(MAX_FREE_TICKETS)]
    strict = "\n".join(f"2026-01-01: a: XYZ-{i}: x" for i in range(250))
    info = parse_change_log(strict + "\n" + free)
    assert info.tickets == [f"XYZ-{i}" for i in range(250)] + [f"TSK-{i}" for i in range(MAX_FREE_TICKETS)]
    assert info.last_date == date(2026, 1, 1)
    # a ticket already found on a change line does not use up the free-form allowance
    overlap = "2026-01-01: a: TSK-0: x\n" + free
    assert parse_change_log(overlap).tickets == [f"TSK-{i}" for i in range(MAX_FREE_TICKETS + 1)]


def test_free_form_cap_still_finds_the_date():
    src = " ".join(f"TSK-{i}" for i in range(300)) + "\n2026-07-01 TSK-999"
    assert parse_change_log(src).last_date == date(2026, 7, 1)


@pytest.mark.parametrize(
    "unit",
    ["A", "-", "1", "ABC-", "AB-1 ABC-", "ABCD-1234567 ", "TSK-1234567", "\u2013", "TSK\u2013", "2026-01-01 ",
     "2026-01-01 TSK-1 ", "x" * 999 + "\n", "\u200b",
     "A\u0301", "\u0301", "UTF-8 ", "TSK-1\u200b"],
)
def test_pathological_free_form_input_is_fast(unit):
    t = time.perf_counter()
    parse_change_log(unit * (1_000_000 // len(unit)))
    assert time.perf_counter() - t < 2


def test_one_mb_of_distinct_tickets_is_fast():
    src = " ".join(f"TSK-{i}" for i in range(150_000))
    assert len(src) > 1_000_000
    t = time.perf_counter()
    assert len(parse_change_log(src).tickets) == MAX_FREE_TICKETS
    assert time.perf_counter() - t < 2


def test_one_mb_of_distinct_strict_tickets_is_fast():
    src = "\n".join(f"2026-01-01: a: XYZ-{i}: x" for i in range(40_000))
    t = time.perf_counter()
    assert len(parse_change_log(src).tickets) == 40_000
    assert time.perf_counter() - t < 2


def test_every_free_form_ticket_is_valid_for_the_rest_of_the_app():
    src = "TSK-1 ABC-123456 XYZ\u20131234 (QQQ-9) https://x/browse/ZZZ-000001 2026-01-01: a: XYZ-7: x"
    tickets = parse_change_log(src).tickets
    assert set(tickets) == {"TSK-1", "ABC-123456", "XYZ-1234", "QQQ-9", "ZZZ-000001", "XYZ-7"}
    for t in tickets:
        assert normalize_ticket(t) == t  # stored form is what a ?ticket= filter compares with
    assert validate_tickets(tickets) == tickets  # release-check pool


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


async def test_scan_finds_free_form_tickets_and_ticket_filter_finds_them(client, tmp_path):
    root = tmp_path / "Packages"
    # entity-encoded en dash and newline (decoded by the XML parser), a CDATA part and a Jira link
    _write_pkg(root, "Fixed TSK&#8211;1234 (see https://jira.example/browse/TSK-77)&#10;"
                     "<![CDATA[also XYZ-5 & co]]>")
    iid = await _scan(client, root)
    aid = _asset_id(client, iid)
    body = client.get(f"/api/assets/{aid}").json()
    assert sorted(body["tickets"]) == ["TSK-1234", "TSK-77", "XYZ-5"] and body["last_change_date"] is None
    for q in ("TSK-1234", "tsk-1234"):
        pkgs = client.get(f"/api/instances/{iid}/packages", params={"ticket": q}).json()
        assert [p["name"] for p in pkgs["items"]] == ["Pkg"], pkgs
        assets = client.get(f"/api/instances/{iid}/assets", params={"ticket": q}).json()["items"]
        assert [a["name"] for a in assets] == ["svc"]
    assert client.get(f"/api/instances/{iid}/assets", params={"ticket": "TSK-12"}).json()["items"] == []


def _old_db_assets(client, rows):
    sf = client.app.state.session_factory
    with sf() as s:
        inst = IntegrationServerInstance(name="A", host="a", port=1, username="u")
        s.add(inst)
        s.flush()
        ids = {}
        for n, desc, removed, stored_date, stored_tickets in rows:
            a = Asset(instance_id=inst.id, package_name="P", qualified_name=f"x:{n}", namespace_path="x", name=n,
                      asset_type="flow", description=desc, last_change_date=stored_date)
            if removed:
                from app.database.models import utcnow
                a.removed_at = utcnow()
            s.add(a)
            s.flush()
            ids[n] = a.id
            for t in stored_tickets:
                s.add(AssetTicket(asset_id=a.id, instance_id=inst.id, ticket=t))
        s.commit()
    return ids


def test_migration_0007_adds_free_form_tickets_and_keeps_existing_rows(client):
    ids = _old_db_assets(client, [
        # stored by the strict-only parser: XYZ-1 and its date; the free-form TSK-1 is missing
        ("a", "2026-05-01: u: XYZ-1: x see TSK-1", False, date(2026, 5, 1), ["XYZ-1"]),
        # free-form only: nothing was stored
        ("b", "2026-06-01 fixed TSK-2", False, None, []),
        # removed assets are covered too
        ("c", "TSK-3", True, None, []),
        # a row the current comment no longer explains is not removed, nor is a set date changed
        ("d", "TSK-4 on 2026-01-01", False, date(2025, 1, 1), ["OLD-1"]),
        ("e", None, False, None, []),
        ("f", "nothing here", False, None, []),
    ])
    engine = client.app.state.engine
    sf = client.app.state.session_factory

    def state():
        with sf() as s:
            rows = {(t.asset_id, t.ticket, t.instance_id is not None) for t in s.scalars(select(AssetTicket))}
            return rows, {a.name: a.last_change_date for a in s.scalars(select(Asset))}

    expected_rows = {(ids["a"], "XYZ-1", True), (ids["a"], "TSK-1", True), (ids["b"], "TSK-2", True),
                     (ids["c"], "TSK-3", True), (ids["d"], "OLD-1", True), (ids["d"], "TSK-4", True)}
    expected_dates = {"a": date(2026, 5, 1), "b": date(2026, 6, 1), "c": None, "d": date(2025, 1, 1),
                      "e": None, "f": None}
    for _ in range(2):  # idempotent
        with engine.begin() as c:
            c.execute(text("UPDATE alembic_version SET version_num = '0006'"))
        run_migrations(engine)
        assert state() == (expected_rows, expected_dates)
    with engine.connect() as c:
        assert c.execute(text("SELECT version_num FROM alembic_version")).scalar() == "0007"


def test_migration_0007_on_an_empty_db(client):
    engine = client.app.state.engine
    with engine.begin() as c:
        c.execute(text("UPDATE alembic_version SET version_num = '0006'"))
    run_migrations(engine)
    with engine.connect() as c:
        assert c.execute(text("SELECT version_num FROM alembic_version")).scalar() == "0007"
        assert c.execute(text("SELECT count(*) FROM asset_ticket")).scalar() == 0
