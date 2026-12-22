"""One running app per app home.

The first launch holds an OS lock on ``<home>/instance.lock`` for as long as its process lives; the operating
system drops it when the process ends, however it ends, so there is never a stale lock. The port it really
listens on is written to ``<home>/instance.json`` so that a later launch can open the browser there.
"""
from __future__ import annotations

import contextlib
import errno
import json
import logging
import os
import sys
import time
import urllib.request

from app.portable.paths import AppPaths
from app.security import LOOPBACK_HOSTS

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

LOCK_NAME = "instance.lock"
INFO_NAME = "instance.json"
APP_ID = "webmethods-explorer"
_HELD_ELSEWHERE = {errno.EACCES, errno.EAGAIN, errno.EWOULDBLOCK, errno.EDEADLK}
_NO_LOCKING = {errno.ENOLCK, errno.EOPNOTSUPP, errno.ENOTSUP}  # e.g. some network filesystems
WRITE_ATTEMPTS = 5

log = logging.getLogger("wm_explorer")


class InstanceLock:
    def __init__(self, paths: AppPaths) -> None:
        self.path = paths.home / LOCK_NAME
        self._fd: int | None = None
        self.unsupported = False  # the filesystem cannot lock: single-instance is off

    def acquire(self) -> bool:
        """Take the lock without waiting; False if another process (or handle) holds it. True with
        ``unsupported`` set where the filesystem has no locks: better to run unguarded than not at all."""
        fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            if sys.platform == "win32":
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)  # one byte from position 0; may lie past the end
            else:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if exc.errno not in _NO_LOCKING:
                os.close(fd)
                if exc.errno in _HELD_ELSEWHERE:
                    return False
                raise
            self.unsupported = True
        self._fd = fd
        return True

    def release(self) -> None:
        """Closing the handle drops the lock. The app itself never calls this: process exit does it."""
        if self._fd is not None:
            if sys.platform == "win32" and not self.unsupported:
                msvcrt.locking(self._fd, msvcrt.LK_UNLCK, 1)
            os.close(self._fd)
            self._fd = None


def server_url(host: str, port: int) -> str:
    """The address to browse to on this computer (a wildcard bind address is not one)."""
    host = {"0.0.0.0": "127.0.0.1", "::": "::1"}.get(host, host)
    return f"http://[{host}]:{port}/" if ":" in host else f"http://{host}:{port}/"


def write_info(paths: AppPaths, host: str, port: int, instance_id: str) -> None:
    """Never fails the start: without the file only a second launch is worse off."""
    target = paths.home / INFO_NAME
    tmp = target.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps({"host": host, "port": port, "instance_id": instance_id}), encoding="utf-8")
        for attempt in range(1, WRITE_ATTEMPTS + 1):
            try:
                os.replace(tmp, target)
                return
            except PermissionError:  # Windows: another process has the target open right now
                if attempt == WRITE_ATTEMPTS:
                    raise
                time.sleep(0.1)
    except OSError as exc:
        log.warning("Could not write %s (%s): a second start will not find this window", target, exc)
        with contextlib.suppress(OSError):
            tmp.unlink(missing_ok=True)


def clear_info(paths: AppPaths) -> None:
    try:
        (paths.home / INFO_NAME).unlink(missing_ok=True)
    except OSError:  # a stale file is harmless: its instance id answers nowhere
        pass


def read_info(paths: AppPaths, configured_host: str) -> tuple[str, str] | None:
    """(url, instance id) of the recorded instance. The file is not trusted: only a loopback or the configured
    host and a plain port number are accepted, and the URL is built here."""
    try:
        data = json.loads((paths.home / INFO_NAME).read_text(encoding="utf-8"))
        host, port, instance_id = data["host"], data["port"], data["instance_id"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if host not in LOOPBACK_HOSTS | {"0.0.0.0", "::", configured_host}:
        return None
    if type(port) is not int or not 0 < port < 65536 or not isinstance(instance_id, str):
        return None
    return server_url(host, port), instance_id


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def answers(url: str, instance_id: str, timeout: float = 2.0) -> bool:
    """Is it really this home's instance that answers at ``url`` (not another program, not another copy)?"""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)
    try:
        with opener.open(url + "api/application", timeout=timeout) as res:
            data = json.loads(res.read(10_000))
        return data["app"] == APP_ID and data["instance_id"] == instance_id
    except Exception:  # noqa: BLE001 - anything unexpected means "not (yet) our app"
        return False


def claim(paths: AppPaths, configured_host: str, wait_s: float) -> tuple[InstanceLock | None, str | None]:
    """``(lock, None)``: the home is ours, start the server. ``(None, url)``: it is already running there.
    ``(None, None)``: something holds the home but did not answer within ``wait_s`` seconds."""
    lock = InstanceLock(paths)
    deadline = time.monotonic() + wait_s
    while True:
        if lock.acquire():  # also when an instance that was shutting down has now gone
            clear_info(paths)
            return lock, None
        info = read_info(paths, configured_host)
        if info and answers(*info):
            return None, info[0]
        if time.monotonic() >= deadline:
            return None, None
        time.sleep(0.2)
