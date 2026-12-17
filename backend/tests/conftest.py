import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.portable.paths import resolve_paths


@pytest.fixture
def paths(tmp_path):
    # Directory with spaces and non-ASCII on purpose.
    return resolve_paths(tmp_path / "wm home ü")


@pytest.fixture
def client(paths, tmp_path):
    app = create_app(paths, static=tmp_path / "nostatic")
    with TestClient(app) as c:
        yield c
