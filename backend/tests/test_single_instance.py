"""Single instance per app home: the OS lock, the info file and what a second launch does."""
from __future__ import annotations

import errno
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from app.portable import single_instance as si
from app.portable import startup
from app.portable.paths import resolve_paths

BACKEND = Path(__file__).resolve().parents[1]
LOCK_CALL = (si.msvcrt, "locking") if sys.platform == "win32" else (si.fcntl, "flock")
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


@pytest.fixture
def home(paths):
    return paths.ensure()


@pytest.fixture
def held(home):
    """Another launch holding the home (a separate open file handle)."""
    lock = si.InstanceLock(home)
    assert lock.acquire()
    yield lock
    lock.release()


@pytest.fixture
def fake_app():
    """An HTTP server that claims to be the app with the given instance id."""
    servers = []

    def start(instance_id: str, app: str = si.APP_ID) -> int:
        body = json.dumps({"app": app, "instance_id": instance_id, "can_shutdown": True}).encode()

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                self.send_response(200)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        servers.append(server)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return server.server_address[1]

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_second_handle_cannot_take_the_lock_until_released(home):
    first, second = si.InstanceLock(home), si.InstanceLock(home)
    assert first.acquire()
    assert not second.acquire()
    first.release()
    assert second.acquire()
    second.release()


def test_other_home_is_independent(home, tmp_path):
    other = resolve_paths(tmp_path / "other").ensure()
    a, b = si.InstanceLock(home), si.InstanceLock(other)
    assert a.acquire() and b.acquire()
    a.release()
    b.release()


def test_lock_of_a_killed_process_is_not_stale(home):
    code = ("import sys, time\nfrom app.portable import single_instance as si\n"
            "from app.portable.paths import resolve_paths\n"
            "lock = si.InstanceLock(resolve_paths(__import__('pathlib').Path(sys.argv[1])))\n"
            "assert lock.acquire()\nprint('locked', flush=True)\ntime.sleep(60)\n")
    proc = subprocess.Popen([sys.executable, "-c", code, str(home.home)], cwd=BACKEND, stdout=subprocess.PIPE)
    try:
        assert proc.stdout.readline().strip() == b"locked"
        lock = si.InstanceLock(home)
        assert not lock.acquire()
        proc.kill()
        proc.wait()
        deadline = time.monotonic() + 5
        while not lock.acquire():
            assert time.monotonic() < deadline
            time.sleep(0.05)
        lock.release()
    finally:
        proc.kill()
        proc.wait()


def test_info_round_trip(home):
    si.write_info(home, "127.0.0.1", 8123, "abc")
    assert si.read_info(home, "127.0.0.1") == ("http://127.0.0.1:8123/", "abc")


@pytest.mark.parametrize("host,url", [
    ("0.0.0.0", "http://127.0.0.1:81/"),
    ("::", "http://[::1]:81/"),
    ("::1", "http://[::1]:81/"),
    ("localhost", "http://localhost:81/"),
])
def test_server_url(host, url):
    assert si.server_url(host, 81) == url


@pytest.mark.parametrize("data", [
    {"host": "evil.example", "port": 80, "instance_id": "x"},
    {"host": "127.0.0.1@evil.example", "port": 80, "instance_id": "x"},
    {"host": "127.0.0.1", "port": "80@evil.example", "instance_id": "x"},
    {"host": "127.0.0.1", "port": True, "instance_id": "x"},
    {"host": "127.0.0.1", "port": 70000, "instance_id": "x"},
    {"host": "127.0.0.1", "port": 80},
    {"host": 1, "port": 80, "instance_id": "x"},
    [1, 2],
])
def test_untrusted_info_is_ignored(home, data):
    (home.home / si.INFO_NAME).write_text(json.dumps(data), encoding="utf-8")
    assert si.read_info(home, "127.0.0.1") is None


def test_configured_host_is_accepted(home):
    si.write_info(home, "192.168.1.5", 8001, "x")
    assert si.read_info(home, "192.168.1.5") == ("http://192.168.1.5:8001/", "x")
    assert si.read_info(home, "127.0.0.1") is None


def test_claim_takes_a_free_home_and_drops_stale_info(home):
    si.write_info(home, "127.0.0.1", 9, "old")
    lock, url = si.claim(home, "127.0.0.1", wait_s=0)
    assert lock is not None and url is None
    assert not (home.home / si.INFO_NAME).exists()
    lock.release()


def test_claim_finds_the_running_instance(home, held, fake_app):
    port = fake_app("abc")
    si.write_info(home, "127.0.0.1", port, "abc")
    assert si.claim(home, "127.0.0.1", wait_s=2) == (None, f"http://127.0.0.1:{port}/")


@pytest.mark.parametrize("answer", [("someone-else", si.APP_ID), ("abc", "another-app")])
def test_claim_does_not_trust_what_is_not_this_instance(home, held, fake_app, answer):
    si.write_info(home, "127.0.0.1", fake_app(*answer), "abc")
    assert si.claim(home, "127.0.0.1", wait_s=0.3) == (None, None)


def test_claim_waits_for_a_starting_instance(home, held, fake_app):
    port = fake_app("abc")
    timer = threading.Timer(0.4, si.write_info, (home, "127.0.0.1", port, "abc"))
    timer.start()
    assert si.claim(home, "127.0.0.1", wait_s=5) == (None, f"http://127.0.0.1:{port}/")


def test_claim_takes_over_when_the_holder_goes_away(home):
    holder = si.InstanceLock(home)
    assert holder.acquire()
    threading.Timer(0.4, holder.release).start()
    lock, url = si.claim(home, "127.0.0.1", wait_s=5)
    assert lock is not None and url is None
    lock.release()


def test_write_info_retries_a_busy_target(home, monkeypatch):
    real, failures = si.os.replace, [PermissionError("busy")] * 2

    def flaky(src, dst):
        if failures:
            raise failures.pop()
        real(src, dst)

    monkeypatch.setattr(si.os, "replace", flaky)
    si.write_info(home, "127.0.0.1", 81, "abc")
    assert si.read_info(home, "127.0.0.1") == ("http://127.0.0.1:81/", "abc")


def test_write_info_never_fails_the_start(home, monkeypatch, caplog):
    def busy(src, dst):
        raise PermissionError("busy")

    monkeypatch.setattr(si.os, "replace", busy)
    si.write_info(home, "127.0.0.1", 81, "abc")
    assert "instance.json" in caplog.text
    assert not list(home.home.glob("instance.*"))


@pytest.mark.parametrize("code", [errno.ENOLCK, errno.EOPNOTSUPP, errno.ENOTSUP])
def test_a_filesystem_without_locks_runs_without_single_instance(home, monkeypatch, code):
    def unsupported(*args):
        raise OSError(code, "no locks here")

    monkeypatch.setattr(*LOCK_CALL, unsupported)
    lock, url = si.claim(home, "127.0.0.1", wait_s=0)
    assert lock is not None and url is None and lock.unsupported
    lock.release()


def test_other_lock_errors_are_not_swallowed(home, monkeypatch):
    def broken(*args):
        raise OSError(errno.EIO, "disk")

    monkeypatch.setattr(*LOCK_CALL, broken)
    with pytest.raises(OSError):
        si.claim(home, "127.0.0.1", wait_s=0)


# --- startup.main() as the second launch ----------------------------------------------------------------


@pytest.fixture
def second_launch(monkeypatch, home):
    opened: list[str] = []
    monkeypatch.setenv("WM_EXPLORER_HOME", str(home.home))
    monkeypatch.setenv("WM_EXPLORER_OPEN_BROWSER", "true")
    monkeypatch.setattr(startup.webbrowser, "open", opened.append)

    def forbidden(*args, **kwargs):
        raise AssertionError("a second launch must not touch this")

    for name in ("apply_pending_restore", "create_app", "setup_logging", "find_free_port"):
        monkeypatch.setattr(startup, name, forbidden)
    return opened


def test_second_launch_opens_the_browser_and_touches_nothing(home, held, fake_app, second_launch, capsys):
    port = fake_app("abc")
    si.write_info(home, "127.0.0.1", port, "abc")
    (home.data / "restore.pending").write_bytes(b"staged")
    assert startup.main() == 0
    assert second_launch == [f"http://127.0.0.1:{port}/"]
    assert "already running" in capsys.readouterr().out
    assert (home.data / "restore.pending").read_bytes() == b"staged"
    assert not home.database_file.exists() and not (home.logs / "explorer.log").exists()


def test_second_launch_respects_open_browser(home, held, fake_app, second_launch, monkeypatch):
    monkeypatch.setenv("WM_EXPLORER_OPEN_BROWSER", "false")
    si.write_info(home, "127.0.0.1", fake_app("abc"), "abc")
    assert startup.main() == 0
    assert second_launch == []


@pytest.mark.parametrize("frozen,pauses", [(False, []), (True, [8])])
def test_the_error_stays_readable_in_a_frozen_build(home, held, second_launch, monkeypatch, frozen, pauses):
    slept: list[float] = []
    monkeypatch.setattr(startup, "SECOND_LAUNCH_WAIT_S", 0)
    monkeypatch.setattr(startup, "is_frozen", lambda: frozen)
    monkeypatch.setattr(startup.time, "sleep", slept.append)
    assert startup.main() == 1
    assert slept == pauses


def test_no_pause_when_the_app_is_already_running(home, held, fake_app, second_launch, monkeypatch):
    slept: list[float] = []
    monkeypatch.setattr(startup, "is_frozen", lambda: True)
    monkeypatch.setattr(startup.time, "sleep", slept.append)
    si.write_info(home, "127.0.0.1", fake_app("abc"), "abc")
    assert startup.main() == 0
    assert slept == []


def test_second_launch_gives_up_on_a_silent_instance(home, held, second_launch, monkeypatch, capsys):
    monkeypatch.setattr(startup, "SECOND_LAUNCH_WAIT_S", 0.3)
    assert startup.main() == 1
    assert "not answering" in capsys.readouterr().err
    assert second_launch == []


# --- two real processes ---------------------------------------------------------------------------------


def _launch(home: Path) -> subprocess.Popen:
    env = {**os.environ, "WM_EXPLORER_HOME": str(home), "WM_EXPLORER_OPEN_BROWSER": "false",
           "WM_EXPLORER_PORT": "8150", "WM_EXPLORER_HOST": "127.0.0.1", "PYTHONUNBUFFERED": "1"}
    return subprocess.Popen([sys.executable, "-m", "app.portable.startup"], cwd=BACKEND, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8",
                            errors="replace")


def _wait_until_held(home: Path, proc: subprocess.Popen) -> None:
    paths = resolve_paths(home).ensure()
    deadline = time.monotonic() + 30
    while True:
        lock = si.InstanceLock(paths)
        if not lock.acquire():
            return
        lock.release()
        assert proc.poll() is None and time.monotonic() < deadline
        time.sleep(0.05)


def test_two_processes_then_shutdown(tmp_path):
    home = tmp_path / "wm home"
    first = _launch(home)
    second = None
    try:
        _wait_until_held(home, first)
        second = _launch(home)  # at once: the first is usually still starting
        out, err = second.communicate(timeout=60)
        assert second.returncode == 0, err
        assert "already running" in out
        url, instance_id = si.read_info(resolve_paths(home), "127.0.0.1")
        assert url in out and int(url.rsplit(":", 1)[1].strip("/")) >= 8150
        req = urllib.request.Request(url + "api/application/shutdown", method="POST",
                                     headers={"X-Requested-With": "wm-explorer"})
        with OPENER.open(req, timeout=10) as res:
            assert res.status == 202
        assert first.wait(timeout=30) == 0
        assert not (home / si.INFO_NAME).exists()
        lock = si.InstanceLock(resolve_paths(home))
        assert lock.acquire()
        lock.release()
    finally:
        for proc in (first, second):
            if proc and proc.poll() is None:
                proc.kill()
                proc.wait()
