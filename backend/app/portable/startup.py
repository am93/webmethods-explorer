"""Entry point for the portable executable and ``python -m app.portable.startup``."""
from __future__ import annotations

import logging
import socket
import sys
import threading
import webbrowser
from logging.handlers import RotatingFileHandler

import uvicorn

from app.config import get_settings
from app.main import create_app
from app.portable.paths import resolve_paths
from app.security import LOOPBACK_HOSTS, host_name
from app.services.backup_service import apply_pending_restore


def find_free_port(host: str, start: int, attempts: int = 100) -> int:
    for port in range(start, start + attempts):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if sys.platform != "win32":  # on Windows SO_REUSEADDR would allow stealing a busy port
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind((host, port))
            except OSError:
                continue
            return port
    raise RuntimeError(f"No free port found in {start}-{start + attempts - 1}")


def setup_logging(log_dir, level: str) -> None:
    handlers: list[logging.Handler] = [
        RotatingFileHandler(log_dir / "explorer.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8")
    ]
    if sys.stderr is not None:  # None in windowed frozen builds
        handlers.append(logging.StreamHandler())
    logging.basicConfig(
        level=level, handlers=handlers, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )


def main() -> int:
    settings = get_settings()
    paths = resolve_paths().ensure()
    setup_logging(paths.logs, settings.log_level)
    log = logging.getLogger("wm_explorer")
    if host_name(settings.host) not in LOOPBACK_HOSTS and not settings.allow_remote:
        print(f"Refusing to listen on {settings.host}: the app has no login and is meant for this computer "
              "only. Set WM_EXPLORER_ALLOW_REMOTE=true if you really want that.", file=sys.stderr)
        return 2
    try:
        apply_pending_restore(paths)  # swap in a staged DB restore before the DB is opened
        port = find_free_port(settings.host, settings.port)
        app = create_app(paths)
        url = f"http://{settings.host}:{port}/"
        log.info("Serving on %s (home: %s)", url, paths.home)
        print(f"webMethods Explorer running at {url}  (Ctrl+C to quit)", flush=True)
        if settings.open_browser:
            threading.Timer(1.0, lambda: webbrowser.open(url)).start()
        # uvicorn installs SIGINT/SIGTERM handlers and shuts down gracefully.
        uvicorn.run(app, host=settings.host, port=port, log_config=None)
        return 0
    except Exception as exc:  # noqa: BLE001
        log.exception("Startup failed")
        print(f"Startup failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
