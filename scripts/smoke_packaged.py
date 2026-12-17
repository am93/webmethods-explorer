#!/usr/bin/env python3
"""Smoke-test a built WebMethodsExplorer bundle.

Usage:
    python scripts/smoke_packaged.py path/to/WebMethodsExplorer-<tag>-<os>-x64.zip
    python scripts/smoke_packaged.py path/to/WebMethodsExplorer/   (an assembled folder)

The bundle is copied/extracted into a temp directory whose name contains spaces and
non-ASCII characters, then launched with WM_EXPLORER_OPEN_BROWSER=false. Checks:
  1. "running at" is printed and /api/health answers; SPA root is served
  2. the SQLite DB exists in <exe dir>/data (and no DB leaked into the bundle's _internal dir)
  3. after a graceful stop and restart, data written in between is still there
  4. WM_EXPLORER_HOME override puts data in the override dir
Exit code 0 only if every check passes.
"""
from __future__ import annotations

import os
import queue
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile
from pathlib import Path

EXE_NAME = "WebMethodsExplorer" + (".exe" if sys.platform == "win32" else "")
DB_NAME = "webmethods_explorer.db"
STARTUP_TIMEOUT = 90.0
STOP_TIMEOUT = 30.0
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # never use a proxy for localhost


class Smoke(Exception):
    pass


def check(cond: bool, msg: str) -> None:
    if not cond:
        raise Smoke(msg)
    print(f"  ok: {msg}", flush=True)


def http_get(url: str, timeout: float = 5.0) -> tuple[int, str]:
    with _OPENER.open(url, timeout=timeout) as r:
        return r.status, r.read().decode("utf-8", "replace")


class Running:
    """A launched executable with its stdout drained on a thread."""

    def __init__(self, exe: Path, env_extra: dict[str, str]):
        env = {**os.environ, "WM_EXPLORER_OPEN_BROWSER": "false"}
        env.pop("WM_EXPLORER_HOME", None)
        env.update(env_extra)
        kwargs: dict = {}
        if sys.platform == "win32":
            kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
        self.proc = subprocess.Popen(
            [str(exe)], cwd=exe.parent, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **kwargs
        )
        self.lines: list[str] = []
        self._q: queue.Queue[str] = queue.Queue()
        threading.Thread(target=self._drain, daemon=True).start()

    def _drain(self) -> None:
        assert self.proc.stdout is not None
        for raw in iter(self.proc.stdout.readline, b""):
            line = raw.decode("utf-8", "replace").rstrip()
            self.lines.append(line)
            self._q.put(line)

    def wait_url(self) -> str:
        deadline = time.monotonic() + STARTUP_TIMEOUT
        while time.monotonic() < deadline:
            try:
                line = self._q.get(timeout=0.5)
            except queue.Empty:
                if self.proc.poll() is not None:
                    raise Smoke(f"process exited early (code {self.proc.returncode}):\n" + "\n".join(self.lines))
                continue
            m = re.search(r"running at (http://\S+?)(?:\s|$)", line)
            if m:
                return m.group(1)
        raise Smoke("timed out waiting for 'running at'; output:\n" + "\n".join(self.lines))

    def wait_healthy(self, url: str) -> None:
        deadline = time.monotonic() + STARTUP_TIMEOUT
        last = ""
        while time.monotonic() < deadline:
            try:
                status, body = http_get(url + "api/health")
                if status == 200:
                    return
                last = f"HTTP {status}: {body[:200]}"
            except OSError as exc:
                last = str(exc)
            time.sleep(0.5)
        raise Smoke(f"/api/health never became healthy ({last})")

    def stop(self) -> int:
        if self.proc.poll() is None:
            if sys.platform == "win32":
                self.proc.send_signal(signal.CTRL_BREAK_EVENT)
            else:
                self.proc.send_signal(signal.SIGTERM)
        try:
            return self.proc.wait(timeout=STOP_TIMEOUT)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
            raise Smoke("process did not exit gracefully within %ds (killed)" % STOP_TIMEOUT) from None

    def kill(self) -> None:
        if self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait()


def prepare(source: Path, work: Path) -> Path:
    """Return the exe path inside a fresh copy/extraction of `source` under `work`."""
    if source.is_file() and source.suffix == ".zip":
        with zipfile.ZipFile(source) as zf:
            zf.extractall(work)
            # zipfile drops the exec bit; restore it from the stored mode.
            for info in zf.infolist():
                mode = info.external_attr >> 16
                if mode:
                    os.chmod(work / info.filename, mode)
        folders = [p for p in work.iterdir() if p.is_dir()]
        check(len(folders) == 1, f"zip has a single top-level folder ({[p.name for p in folders]})")
        root = folders[0]
    elif source.is_dir():
        root = work / source.name
        shutil.copytree(source, root, symlinks=True)
    else:
        raise Smoke(f"{source} is neither a .zip nor a directory")
    exe = root / EXE_NAME
    check(exe.is_file(), f"{EXE_NAME} present in bundle")
    if sys.platform != "win32":
        exe.chmod(exe.stat().st_mode | 0o111)
    return exe


def run_smoke(source: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="wm smoke ü ") as tmp:
        tmp_path = Path(tmp)
        print(f"Smoke dir: {tmp_path}", flush=True)
        exe = prepare(source, tmp_path / "extract dir")
        root = exe.parent
        for name in ("README.txt", "LICENSE.txt"):
            check((root / name).is_file(), f"{name} shipped")
        check((root / "config" / "instances.example.yaml").is_file(), "config/instances.example.yaml shipped")
        db = root / "data" / DB_NAME

        # --- run 1: default home (next to the executable) ---
        run = Running(exe, {})
        try:
            url = run.wait_url()
            print(f"  server url: {url}", flush=True)
            run.wait_healthy(url)
            check(True, "/api/health answers 200")
            status, body = http_get(url)
            check(status == 200 and '<div id="root">' in body, "SPA root served by the packaged app")
            status, body = http_get(url + "some/client/route")
            check(status == 200 and '<div id="root">' in body, "SPA fallback works for client routes")
            try:
                _, ver = http_get(url + "api/version")
                print(f"  /api/version: {ver.strip()[:200]}", flush=True)
            except OSError:
                pass
            check(db.is_file(), f"database created in home data dir ({db})")
            internal = [p for p in (root / "_internal").rglob("*.db")] if (root / "_internal").is_dir() else []
            check(not internal, f"no database files inside the bundle internals ({internal})")
            code = run.stop()
            print(f"  graceful stop, exit code {code}", flush=True)
        finally:
            run.kill()

        # Write a marker row; a later start must run migrations without recreating the DB.
        con = sqlite3.connect(db)
        con.execute("CREATE TABLE IF NOT EXISTS smoke_marker (v TEXT)")
        con.execute("INSERT INTO smoke_marker VALUES ('persisted')")
        con.commit()
        rev = con.execute("SELECT version_num FROM alembic_version").fetchone()
        con.close()
        check(rev is not None, f"alembic_version stamped ({rev})")

        # --- run 2: restart, data must persist ---
        run = Running(exe, {})
        try:
            url = run.wait_url()
            run.wait_healthy(url)
            check(True, "restart: /api/health answers 200")
            con = sqlite3.connect(db)
            rows = con.execute("SELECT v FROM smoke_marker").fetchall()
            con.close()
            check(rows == [("persisted",)], "data persisted across restart")
            run.stop()
        finally:
            run.kill()

        # --- run 3: WM_EXPLORER_HOME override (also with spaces/non-ASCII) ---
        alt = tmp_path / "alt home ö"
        run = Running(exe, {"WM_EXPLORER_HOME": str(alt)})
        try:
            url = run.wait_url()
            run.wait_healthy(url)
            check((alt / "data" / DB_NAME).is_file(), "WM_EXPLORER_HOME override respected")
            run.stop()
        finally:
            run.kill()
    print("SMOKE TEST PASSED", flush=True)


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    try:
        run_smoke(Path(sys.argv[1]).resolve())
    except Smoke as exc:
        print(f"SMOKE TEST FAILED: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
