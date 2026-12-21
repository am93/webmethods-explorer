"""Packaging checks.

The fast tests validate packaging inputs without PyInstaller. The end-to-end test runs the
real smoke script against a built bundle and is skipped unless WM_PACKAGED_BUNDLE points to a
built .zip or WebMethodsExplorer folder (the release workflow runs the smoke script directly).
"""
from __future__ import annotations

import importlib.util
import os
import sys
from pathlib import Path

import pytest

from app.database.database import MIGRATIONS_DIR

ROOT = Path(__file__).resolve().parents[2]


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def test_spec_bundles_the_paths_the_code_expects():
    spec = (ROOT / "backend" / "pyinstaller.spec").read_text(encoding="utf-8")
    compile(spec, "pyinstaller.spec", "exec")  # syntax check only
    rel = MIGRATIONS_DIR.relative_to(ROOT / "backend").as_posix()
    assert f'"{rel}"' in spec  # destination inside _MEIPASS mirrors the package layout
    assert '"static"' in spec  # app.portable.paths.static_dir -> _MEIPASS/static
    assert "build_info.json" in spec  # app.version._build_info -> _MEIPASS/build_info.json
    assert 'name="WebMethodsExplorer"' in spec
    assert '"dulwich._objects"' in spec  # app.gitview reads git repos with dulwich (native speedups)
    assert (MIGRATIONS_DIR / "versions").is_dir()


def test_spec_ships_third_party_licence_texts():
    """Run the spec's own licence collector (without PyInstaller) against the installed packages."""
    import ast

    source = (ROOT / "backend" / "pyinstaller.spec").read_text(encoding="utf-8")
    tree = ast.parse(source)
    wanted = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_license_files"]
    wanted += [n for n in tree.body if isinstance(n, ast.Assign)
               and any(getattr(t, "id", None) == "THIRD_PARTY_LICENSES" for t in n.targets)]
    ns: dict = {}
    exec(compile(ast.Module(body=wanted, type_ignores=[]), "pyinstaller.spec", "exec"), ns)  # noqa: S102
    assert ns["THIRD_PARTY_LICENSES"] == ("dulwich", "urllib3")
    for dist in ns["THIRD_PARTY_LICENSES"]:
        files = ns["_license_files"](dist)
        assert files and all(Path(src).is_file() and dst == f"third_party_licenses/{dist}" for src, dst in files)
    dulwich_text = Path(ns["_license_files"]("dulwich")[0][0]).read_text(encoding="utf-8")
    assert "Apache License" in dulwich_text
    notice = (ROOT / "packaging" / "LICENSE.txt").read_text(encoding="utf-8")
    assert "third_party_licenses" in notice


def test_distribution_files_exist():
    for name in ("README.txt", "LICENSE.txt", "launcher.py"):
        assert (ROOT / "packaging" / name).is_file()


def test_archive_name_and_tag_sanitising():
    bp = _load("build_portable")
    assert bp.safe_tag("v1.2.3") == "v1.2.3"
    assert bp.safe_tag("feature/x y") == "feature-x-y"
    assert bp.safe_tag("///") == "dev"
    name = bp.archive_name("v1.2.3")
    assert name.startswith("WebMethodsExplorer-v1.2.3-")
    assert name.endswith((".zip",))


def test_make_zip_keeps_top_folder_and_exec_bit(tmp_path):
    bp = _load("build_portable")
    src = tmp_path / "src dir ü" / "WebMethodsExplorer"
    (src / "data").mkdir(parents=True)
    exe = src / "WebMethodsExplorer"
    exe.write_text("x")
    exe.chmod(0o755)
    out = tmp_path / "o.zip"
    bp.make_zip(src, out)
    import zipfile

    with zipfile.ZipFile(out) as zf:
        names = zf.namelist()
        assert "WebMethodsExplorer/WebMethodsExplorer" in names
        assert "WebMethodsExplorer/data/" in names
        if sys.platform != "win32":
            assert (zf.getinfo("WebMethodsExplorer/WebMethodsExplorer").external_attr >> 16) & 0o111


@pytest.mark.skipif(not os.environ.get("WM_PACKAGED_BUNDLE"), reason="set WM_PACKAGED_BUNDLE to a built bundle")
def test_packaged_bundle_smoke():
    smoke = _load("smoke_packaged")
    smoke.run_smoke(Path(os.environ["WM_PACKAGED_BUNDLE"]))
