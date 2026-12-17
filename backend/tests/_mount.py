"""Test helper: mount batch-2 routers whether or not main.py has registered them yet."""
from fastapi.testclient import TestClient

from app.api import backups, exports, settings
from app.api import instances as instances_api
from app.main import create_app


def make_client(paths, tmp_path):
    app = create_app(paths, static=tmp_path / "nostatic")
    registered = {getattr(r, "path", "") for r in app.routes}
    for path, mod in (("/api/settings", settings), ("/api/backups", backups),
                      ("/api/export/graph", exports), ("/api/instances", instances_api)):
        if path not in registered:
            app.include_router(mod.router)
    app.router.routes.sort(key=lambda r: getattr(r, "path", "") == "/{path:path}")
    return TestClient(app)
