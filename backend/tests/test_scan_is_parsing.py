"""IS parsing is UNVERIFIED: these tests pin tolerance (missing fields, odd containers), not real shapes."""
import pytest

from app.scanner import is_parsing as p
from app.scanner.asset_types import REGISTRY, normalize_asset_type, register_asset_type
from app.scanner.inventory_source import SourceParseError


def test_packages_tolerant_shapes():
    assert [x.name for x in p.parse_packages([{"name": "A"}, "B"])] == ["A", "B"]
    assert [x.name for x in p.parse_packages({"packages": [{"packageName": "C", "enabled": "true"}]})] == ["C"]
    assert p.parse_packages({"packages": [{"packageName": "C", "enabled": "true"}]})[0].enabled is True
    with pytest.raises(SourceParseError):
        p.parse_packages("<html>")


def test_assets_missing_fields_not_fabricated():
    assets, warns = p.parse_assets(
        {"assets": [{"name": "a.b:c", "type": "flowService", "referencesError": "x"}, {"type": "flow"}, 5]}, "P"
    )
    assert len(assets) == 1 and len(warns) == 2
    a = assets[0]
    assert a.qualified_name == "a.b:c" and a.description is None and a.checksum is None
    assert a.deprecated is None and a.references_error == "x" and a.references == []


def test_checksums_fallback_none():
    assert p.parse_checksums("garbage") is None
    assert p.parse_checksums({"checksums": [{"name": "a:b", "type": "flow", "checksum": "1"}]}) == {("a:b", "flow"): "1"}


def test_asset_type_registry():
    assert normalize_asset_type("flowService") == "flow"
    assert normalize_asset_type(" Flow-Service ") == "flow"
    assert normalize_asset_type("somethingNew") == "somethingNew"  # stored as-is
    assert "somethingNew" in REGISTRY.unknown_seen
    assert normalize_asset_type(None) == "unknown"
    register_asset_type("somethingNew", "Something", ("snew",))
    assert normalize_asset_type("snew") == "somethingNew"
