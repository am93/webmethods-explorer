"""Portable directory resolution.

Persistent data must never live in the PyInstaller extraction directory
(``sys._MEIPASS``). In a frozen build the home is the folder containing the
executable; otherwise it is ``<repo>/.wm-explorer``. ``WM_EXPLORER_HOME``
overrides both.
"""
from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path

ENV_HOME = "WM_EXPLORER_HOME"


@dataclass(frozen=True)
class AppPaths:
    home: Path
    config: Path
    data: Path
    logs: Path
    backups: Path

    @property
    def database_file(self) -> Path:
        return self.data / "webmethods_explorer.db"

    def ensure(self) -> AppPaths:
        for d in (self.home, self.config, self.data, self.logs, self.backups):
            d.mkdir(parents=True, exist_ok=True)
        if os.name == "posix":  # the cache holds package paths and contents: this user only
            for d in (self.config, self.data, self.logs, self.backups):
                try:
                    d.chmod(0o700)
                except OSError:
                    pass
        return self


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def default_home() -> Path:
    env = os.environ.get(ENV_HOME)
    if env:
        return Path(env).expanduser().resolve()
    if is_frozen():
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[3] / ".wm-explorer"


def resolve_paths(home: Path | None = None) -> AppPaths:
    home = (home or default_home()).resolve()
    return AppPaths(
        home=home,
        config=home / "config",
        data=home / "data",
        logs=home / "logs",
        backups=home / "backups",
    )


def bundled_resource_dir() -> Path:
    """Read-only resources shipped with the app (static frontend, migrations)."""
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        return Path(meipass)
    return Path(__file__).resolve().parents[2]


def static_dir() -> Path | None:
    """Locate the built frontend, or None if it has not been built."""
    candidates = [
        bundled_resource_dir() / "static",
        Path(__file__).resolve().parents[3] / "frontend" / "dist",
    ]
    for c in candidates:
        if (c / "index.html").is_file():
            return c
    return None
