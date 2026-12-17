from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api import (
    application,
    backups,
    dependencies,
    diagnostics,
    exports,
    instances,
    packages,
    scans,
    search,
    settings,
)
from app.api import assets as assets_api
from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.portable.paths import AppPaths, resolve_paths, static_dir
from app.services import scan_service, scheduler
from app.services.connection_tester import ISConnectionTester
from app.version import __version__

log = logging.getLogger("wm_explorer")


def create_app(paths: AppPaths | None = None, static: Path | None = None) -> FastAPI:
    paths = (paths or resolve_paths()).ensure()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        engine = create_db_engine(paths.database_file)
        run_migrations(engine)
        app.state.paths = paths
        app.state.engine = engine
        app.state.session_factory = make_session_factory(engine)
        app.state.connection_tester = ISConnectionTester()
        await scan_service.startup_recover(app)
        scheduler.start_scheduler(app)
        log.info("Database ready at %s", paths.database_file)
        yield
        await scheduler.stop_scheduler(app)
        await scan_service.shutdown(app)
        engine.dispose()

    app = FastAPI(title="webMethods Explorer", version=__version__, lifespan=lifespan)
    routers = (
        application, instances, packages, assets_api, search,
        dependencies, exports, settings, backups, scans, diagnostics,
    )
    for module in routers:
        app.include_router(module.router)

    root = static if static is not None else static_dir()
    if root is not None:
        root = root.resolve()
        assets = root / "assets"
        if assets.is_dir():
            app.mount("/assets", StaticFiles(directory=assets), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str) -> FileResponse:
            if path.startswith("api/"):
                raise HTTPException(404)
            candidate = (root / path).resolve()
            # Path-traversal guard: only serve files inside the static root.
            if path and candidate.is_file() and root in candidate.parents:
                return FileResponse(candidate)
            return FileResponse(root / "index.html")

    return app
