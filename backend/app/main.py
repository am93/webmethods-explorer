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
    git,
    instances,
    packages,
    release_check,
    scans,
    search,
    settings,
)
from app.api import assets as assets_api
from app.config import get_settings
from app.database.database import create_db_engine, make_session_factory, run_migrations
from app.portable.paths import AppPaths, resolve_paths, static_dir
from app.security import (
    LOOPBACK_HOSTS,
    RequestGuard,
    SecurityHeaders,
    host_name,
    inline_script_hashes,
    security_headers,
)
from app.services import scan_service, scheduler
from app.version import __version__

log = logging.getLogger("wm_explorer")


def create_app(paths: AppPaths | None = None, static: Path | None = None) -> FastAPI:
    paths = (paths or resolve_paths()).ensure()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        engine = create_db_engine(paths.database_file)
        run_migrations(engine, paths)
        app.state.paths = paths
        app.state.engine = engine
        app.state.session_factory = make_session_factory(engine)
        await scan_service.startup_recover(app)
        scheduler.start_scheduler(app)
        log.info("Database ready at %s", paths.database_file)
        yield
        await scheduler.stop_scheduler(app)
        await scan_service.shutdown(app)
        engine.dispose()

    # /docs and /redoc load their JavaScript from a CDN: not offered (the OpenAPI document itself stays).
    app = FastAPI(title="webMethods Explorer", version=__version__, lifespan=lifespan,
                  docs_url=None, redoc_url=None)
    routers = (
        application, instances, packages, assets_api, search, release_check, git,
        dependencies, exports, settings, backups, scans, diagnostics,
    )
    for module in routers:
        app.include_router(module.router)

    root = static if static is not None else static_dir()
    hashes = inline_script_hashes(root / "index.html") if root is not None else []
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

    # Added last = outermost. Hosts: loopback names (+ the configured host if the user exposed it).
    allowed = set(LOOPBACK_HOSTS)
    configured = host_name(get_settings().host)
    if configured not in ("0.0.0.0", "::"):
        allowed.add(configured)
    allowed |= {h.strip().lower() for h in get_settings().allowed_hosts.split(",") if h.strip()}
    app.add_middleware(SecurityHeaders, headers=security_headers(hashes))
    app.add_middleware(RequestGuard, allowed_hosts=frozenset(allowed))
    return app
