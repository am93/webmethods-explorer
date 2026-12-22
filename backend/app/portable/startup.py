"""Entry point for the portable executable and ``python -m app.portable.startup``."""
from __future__ import annotations

import contextlib
import logging
import os
import socket
import sys
import threading
import time
import uuid
import webbrowser
from logging.handlers import RotatingFileHandler

import uvicorn

from app.config import get_settings
from app.main import create_app
from app.portable import single_instance
from app.portable.paths import is_frozen, resolve_paths
from app.security import LOOPBACK_HOSTS, host_name
from app.services.backup_service import apply_pending_restore

SECOND_LAUNCH_WAIT_S = 30.0  # how long a second launch waits for the first one to answer
GRACEFUL_TIMEOUT_S = 5  # open connections are cut off after this
EXIT_BACKSTOP_S = 20.0  # after "Shut down": the process ends by then even if a worker thread is stuck
ERROR_PAUSE_S = 8  # a double-clicked exe closes its window on exit: time to read why it did not start

_instance_lock: single_instance.InstanceLock | None = None  # held until the process ends


def _arm_exit_backstop(seconds: float) -> threading.Timer:
    """A thread reading a slow folder cannot be interrupted and Python waits for it at exit; this ends our own
    process anyway. Database writes are transactions, so the next start finds a consistent database."""
    def force_exit() -> None:
        try:
            logging.getLogger("wm_explorer").warning(
                "Still running %g s after the shutdown request: exiting anyway", seconds)
        finally:
            os._exit(0)

    timer = threading.Timer(seconds, force_exit)
    timer.daemon = True
    timer.start()
    return timer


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


def _open_running(url: str, open_browser: bool) -> int:
    print(f"webMethods Explorer is already running at {url}", flush=True)
    if open_browser:
        webbrowser.open(url)
    return 0


def main() -> int:
    global _instance_lock
    settings = get_settings()
    paths = resolve_paths().ensure()
    if host_name(settings.host) not in LOOPBACK_HOSTS and not settings.allow_remote:
        print(f"Refusing to listen on {settings.host}: the app has no login and is meant for this computer "
              "only. Set WM_EXPLORER_ALLOW_REMOTE=true if you really want that.", file=sys.stderr)
        return 2
    # Before anything that touches the log file or the database: is this app home already in use?
    try:
        lock, running = single_instance.claim(paths, settings.host, SECOND_LAUNCH_WAIT_S)
    except OSError as exc:
        print(f"Startup failed: cannot lock {paths.home}: {exc}", file=sys.stderr)
        return 1
    if running:
        return _open_running(running, settings.open_browser)
    if lock is None:
        print(f"Another webMethods Explorer is using {paths.home} but is not answering. "
              "Wait a moment and try again, or close its window first.", file=sys.stderr, flush=True)
        if is_frozen():
            time.sleep(ERROR_PAUSE_S)
        return 1
    _instance_lock = lock
    setup_logging(paths.logs, settings.log_level)
    log = logging.getLogger("wm_explorer")
    if lock.unsupported:
        log.warning("%s is on a filesystem without file locking: a second start is not detected. "
                    "Do not run two copies on this folder.", paths.home)
    try:
        apply_pending_restore(paths)  # swap in a staged DB restore before the DB is opened
        port = find_free_port(settings.host, settings.port)
        app = create_app(paths)
        url = single_instance.server_url(settings.host, port)
        server = uvicorn.Server(uvicorn.Config(
            app, host=settings.host, port=port, log_config=None,
            timeout_graceful_shutdown=GRACEFUL_TIMEOUT_S,
            proxy_headers=False,  # the client address decides who may shut down: never take it from a header
        ))

        def request_shutdown() -> None:
            log.info("Shutdown requested from the web UI")
            server.should_exit = True
            _arm_exit_backstop(EXIT_BACKSTOP_S)

        app.state.request_shutdown = request_shutdown
        app.state.instance_id = uuid.uuid4().hex
        single_instance.write_info(paths, settings.host, port, app.state.instance_id)
        log.info("Serving on %s (home: %s)", url, paths.home)
        print(f"webMethods Explorer running at {url}  (Ctrl+C to quit)", flush=True)
        if settings.open_browser:
            threading.Timer(1.0, lambda: webbrowser.open(url)).start()
        # uvicorn installs SIGINT/SIGTERM handlers, shuts down gracefully and then re-raises the signal.
        with contextlib.suppress(KeyboardInterrupt):
            server.run()
        return 0 if server.started else 1
    except Exception as exc:  # noqa: BLE001
        log.exception("Startup failed")
        print(f"Startup failed: {exc}", file=sys.stderr)
        return 1
    finally:
        single_instance.clear_info(paths)


if __name__ == "__main__":
    sys.exit(main())
