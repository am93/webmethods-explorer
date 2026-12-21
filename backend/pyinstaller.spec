# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller one-folder spec for WebMethodsExplorer.

Build (from the repo root, after building the frontend):
    python scripts/build_portable.py --tag v0.1.0
or directly:
    cd backend && pyinstaller pyinstaller.spec --noconfirm

Layout inside the bundle (sys._MEIPASS, i.e. <exe dir>/_internal):
    static/                    <- frontend/dist (app.portable.paths.static_dir)
    app/database/migrations/   <- Alembic scripts (app.database.database.MIGRATIONS_DIR,
                                  resolved relative to the app package, which PyInstaller
                                  places under _MEIPASS)
    build_info.json            <- app.version._build_info() looks for _MEIPASS/build_info.json
"""
import datetime
import json
import os
import subprocess
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

BACKEND = Path(SPECPATH).resolve()  # noqa: F821 - provided by PyInstaller
ROOT = BACKEND.parent
DIST_STATIC = ROOT / "frontend" / "dist"
MIGRATIONS = BACKEND / "app" / "database" / "migrations"

if not (DIST_STATIC / "index.html").is_file():
    raise SystemExit(f"frontend not built: {DIST_STATIC / 'index.html'} missing (run scripts/build_frontend.py)")
if not (MIGRATIONS / "versions").is_dir():
    raise SystemExit(f"Alembic migrations not found at {MIGRATIONS}")


def _git_commit() -> str:
    env = os.environ.get("WM_BUILD_COMMIT")
    if env:
        return env
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--short=12", "HEAD"], cwd=ROOT, capture_output=True, text=True, timeout=15
        )
        return out.stdout.strip() if out.returncode == 0 and out.stdout.strip() else "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


# Written to the work dir (never into the source tree) and bundled at the bundle root.
_info_dir = Path(os.environ.get("WM_BUILD_INFO_DIR") or (BACKEND / "build" / "info"))
_info_dir.mkdir(parents=True, exist_ok=True)
_info_file = _info_dir / "build_info.json"
_info_file.write_text(
    json.dumps(
        {
            "build_date": os.environ.get("WM_BUILD_DATE")
            or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "git_commit": _git_commit(),
            "tag": os.environ.get("WM_BUILD_TAG", ""),
        },
        indent=2,
    ),
    encoding="utf-8",
)

datas = [
    (str(DIST_STATIC), "static"),
    (str(MIGRATIONS), "app/database/migrations"),  # includes versions/*.py and script.py.mako
    (str(_info_file), "."),
]
datas += collect_data_files("alembic")  # script templates etc.

# Licence texts of bundled packages whose licence asks for the text to be shipped with the binary
# (dulwich: Apache-2.0, used under Apache-2.0 of its dual licence; urllib3: MIT). They are taken from the
# installed wheels' ``*.dist-info/licenses/`` (or LICEN*/COPYING* at the dist-info root) and land in
# ``_internal/third_party_licenses/<package>/``.
THIRD_PARTY_LICENSES = ("dulwich", "urllib3")


def _license_files(dist_name):
    import importlib.metadata

    dist = importlib.metadata.distribution(dist_name)
    found = []
    for f in dist.files or ():
        parts = str(f).replace("\\", "/").split("/")
        in_licenses = len(parts) > 2 and parts[0].endswith(".dist-info") and parts[1] == "licenses"
        at_root = (
            len(parts) == 2
            and parts[0].endswith(".dist-info")
            and parts[1].upper().startswith(("LICEN", "COPYING"))
        )
        if in_licenses or at_root:
            found.append(dist.locate_file(f))
    if not found:
        raise SystemExit(f"No licence file found in the installed {dist_name} distribution")
    return [(str(f), f"third_party_licenses/{dist_name}") for f in found]


for _dist in THIRD_PARTY_LICENSES:
    datas += _license_files(_dist)

hiddenimports = []
# Migration scripts are loaded from disk by Alembic, so their imports are invisible to analysis.
hiddenimports += collect_submodules("app")
hiddenimports += collect_submodules("alembic")
hiddenimports += collect_submodules("uvicorn")  # loops/protocols/lifespan are chosen at runtime
hiddenimports += collect_submodules("sqlalchemy.dialects.sqlite")
# dulwich imports its optional native speedups inside try/except; name them so the bundle keeps them
# (a build Python without the binary wheel only warns; dulwich then runs as pure Python).
hiddenimports += ["dulwich._objects", "dulwich._pack", "dulwich._diff_tree"]
hiddenimports += ["sqlalchemy.dialects.sqlite.pysqlite", "mako.template", "pydantic_settings", "sqlite3"]
for optional in ("websockets", "wsproto", "httptools", "h11", "anyio._backends._asyncio"):
    hiddenimports.append(optional)

a = Analysis(  # noqa: F821
    [str(ROOT / "packaging" / "launcher.py")],
    pathex=[str(BACKEND)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    runtime_hooks=[],
    excludes=["tkinter", "pytest", "ruff", "IPython", "matplotlib", "numpy"],
    noarchive=False,
)
pyz = PYZ(a.pure)  # noqa: F821

_icon = ROOT / "packaging" / "icon.ico"
exe = EXE(  # noqa: F821
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="WebMethodsExplorer",
    debug=False,
    strip=False,
    upx=False,
    console=True,
    icon=str(_icon) if _icon.is_file() and os.name == "nt" else None,
)
coll = COLLECT(  # noqa: F821
    exe, a.binaries, a.datas, strip=False, upx=False, name="WebMethodsExplorer"
)
