#!/usr/bin/env python3
"""Build the portable distribution zip for the current OS.

    python scripts/build_portable.py --tag v0.1.0 [--smoke] [--skip-frontend] [--out dist-portable]

Produces <out>/WebMethodsExplorer-<tag>-<windows|linux>-x64.zip (plus .sha256) containing

    WebMethodsExplorer/
        WebMethodsExplorer[.exe]   + _internal/   (PyInstaller one-folder runtime)
        README.txt  LICENSE.txt
        config/instances.example.yaml
        data/  logs/  backups/
"""
from __future__ import annotations

import argparse
import hashlib
import os
import platform
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
PACKAGING = ROOT / "packaging"
APP = "WebMethodsExplorer"
sys.path.insert(0, str(Path(__file__).resolve().parent))


def os_label() -> str:
    if sys.platform == "win32":
        return "windows"
    if sys.platform.startswith("linux"):
        return "linux"
    if sys.platform == "darwin":
        return "macos"  # local development builds only; not a supported release target
    raise SystemExit(f"unsupported platform {sys.platform}")


def arch_label() -> str:
    m = platform.machine().lower()
    return "x64" if m in ("amd64", "x86_64") else m


def safe_tag(tag: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "-", tag).strip("-") or "dev"


def archive_name(tag: str) -> str:
    return f"{APP}-{safe_tag(tag)}-{os_label()}-{arch_label()}.zip"


def default_tag() -> str:
    try:
        out = subprocess.run(
            ["git", "describe", "--tags", "--always", "--dirty"], cwd=ROOT, capture_output=True, text=True
        )
        if out.returncode == 0 and out.stdout.strip():
            return out.stdout.strip()
    except OSError:
        pass
    return "dev"


def run_pyinstaller(workdir: Path, distdir: Path, tag: str) -> Path:
    env = {**os.environ, "WM_BUILD_TAG": tag, "WM_BUILD_INFO_DIR": str(workdir / "info")}
    cmd = [
        sys.executable, "-m", "PyInstaller", str(BACKEND / "pyinstaller.spec"),
        "--noconfirm", "--clean", "--workpath", str(workdir), "--distpath", str(distdir),
    ]  # fmt: skip
    subprocess.run(cmd, cwd=BACKEND, env=env, check=True)
    out = distdir / APP
    exe = out / (APP + (".exe" if sys.platform == "win32" else ""))
    if not exe.is_file():
        raise SystemExit(f"PyInstaller did not produce {exe}")
    return out


def assemble(pyi_out: Path, stage: Path) -> Path:
    folder = stage / APP
    if folder.exists():
        shutil.rmtree(folder)
    shutil.copytree(pyi_out, folder, symlinks=True)
    shutil.copy2(PACKAGING / "README.txt", folder / "README.txt")
    shutil.copy2(PACKAGING / "LICENSE.txt", folder / "LICENSE.txt")
    (folder / "config").mkdir()
    shutil.copy2(ROOT / "config" / "instances.example.yaml", folder / "config" / "instances.example.yaml")
    for d in ("data", "logs", "backups"):
        (folder / d).mkdir()
        # Empty dirs are not reliably preserved by all unzip tools; the app recreates them anyway.
        (folder / d / ".keep").write_text("", encoding="utf-8")
    return folder


def make_zip(folder: Path, zip_path: Path) -> None:
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for path in sorted(folder.rglob("*")):
            arc = path.relative_to(folder.parent).as_posix()  # unicode names -> UTF-8 flag set by zipfile
            if path.is_dir():
                zf.write(path, arc + "/")
            else:
                zf.write(path, arc)  # keeps the POSIX mode (exec bit) of the Linux binary


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tag", default=None, help="release tag used in the file name (default: git describe)")
    ap.add_argument("--out", default=str(ROOT / "dist-portable"), help="output directory")
    ap.add_argument("--skip-frontend", action="store_true", help="reuse existing frontend/dist")
    ap.add_argument("--smoke", action="store_true", help="smoke-test the resulting zip")
    args = ap.parse_args()

    tag = args.tag or default_tag()
    out = Path(args.out).resolve()
    build = out / "_build"
    if build.exists():
        shutil.rmtree(build)
    build.mkdir(parents=True)

    if not args.skip_frontend:
        from build_frontend import build_frontend

        build_frontend()
    elif not (ROOT / "frontend" / "dist" / "index.html").is_file():
        raise SystemExit("--skip-frontend given but frontend/dist/index.html does not exist")

    pyi_out = run_pyinstaller(build / "work", build / "pyi", tag)
    folder = assemble(pyi_out, build / "stage")
    zip_path = out / archive_name(tag)
    make_zip(folder, zip_path)
    digest = sha256(zip_path)
    (zip_path.with_name(zip_path.name + ".sha256")).write_text(f"{digest}  {zip_path.name}\n", encoding="utf-8")
    print(f"Built {zip_path} ({zip_path.stat().st_size / 1e6:.1f} MB) sha256={digest}")

    if args.smoke:
        from smoke_packaged import Smoke, run_smoke

        try:
            run_smoke(zip_path)
        except Smoke as exc:
            print(f"SMOKE TEST FAILED: {exc}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
