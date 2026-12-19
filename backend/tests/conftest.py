import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.portable.paths import resolve_paths

# The app only answers loopback Host headers and requires X-Requested-With on state-changing requests
# (see app/security.py): the test client behaves like the real UI. Security tests override both explicitly.
_orig_init = TestClient.__init__


def _init(self, app, *args, **kwargs):
    kwargs.setdefault("base_url", "http://127.0.0.1")
    headers = dict(kwargs.get("headers") or {})
    headers.setdefault("X-Requested-With", "wm-explorer")
    kwargs["headers"] = headers
    _orig_init(self, app, *args, **kwargs)


TestClient.__init__ = _init



@pytest.fixture
def paths(tmp_path):
    # Directory with spaces and non-ASCII on purpose.
    return resolve_paths(tmp_path / "wm home ü")


@pytest.fixture
def client(paths, tmp_path):
    app = create_app(paths, static=tmp_path / "nostatic")
    with TestClient(app) as c:
        yield c
