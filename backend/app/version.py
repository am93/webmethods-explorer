"""Application version and build metadata."""
from __future__ import annotations

import json
import sys
from pathlib import Path

__version__ = "0.1.0"


def _build_info() -> dict[str, str]:
    """Build info is written to build_info.json by scripts/build_portable.py."""
    candidates = [Path(__file__).with_name("build_info.json")]
    if getattr(sys, "_MEIPASS", None):
        candidates.insert(0, Path(sys._MEIPASS) / "build_info.json")
    for path in candidates:
        if path.is_file():
            try:
                return json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                pass
    return {}


def get_version_info() -> dict[str, str]:
    info = _build_info()
    return {
        "version": __version__,
        "build_date": info.get("build_date", "development"),
        "git_commit": info.get("git_commit", "unknown"),
    }
