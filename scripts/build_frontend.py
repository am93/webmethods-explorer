#!/usr/bin/env python3
"""Build the React frontend into frontend/dist (npm ci + npm run build)."""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"


def build_frontend(install: bool = True) -> Path:
    npm = shutil.which("npm")  # resolves npm.cmd on Windows
    if not npm:
        raise SystemExit("npm not found on PATH (Node.js 20+ required)")
    if install:
        # npm ci needs a lockfile and is reproducible; fall back to install without one.
        cmd = "ci" if (FRONTEND / "package-lock.json").is_file() else "install"
        subprocess.run([npm, cmd], cwd=FRONTEND, check=True)
    subprocess.run([npm, "run", "build"], cwd=FRONTEND, check=True)
    index = FRONTEND / "dist" / "index.html"
    if not index.is_file():
        raise SystemExit(f"Frontend build finished but {index} is missing")
    return FRONTEND / "dist"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--no-install", action="store_true", help="skip npm ci (use existing node_modules)")
    args = ap.parse_args()
    print("Frontend built at", build_frontend(install=not args.no_install))
    return 0


if __name__ == "__main__":
    sys.exit(main())
