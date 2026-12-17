# webMethods Explorer

Read-only dependency explorer for IBM webMethods Integration Server 11.1.
Single Python process (FastAPI + SQLite) serving a React SPA. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Development
```
cd backend && python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/pytest
cd frontend && npm ci && npm run build      # backend serves frontend/dist
scripts/start.sh                            # http://127.0.0.1:8000
```
Data lives in `.wm-explorer/` (override with `WM_EXPLORER_HOME`).

## Status
Phase 1 (skeleton) done. Integration Server connectivity is Phase 2 and will be
verified against the real OpenAPI document before any endpoint is relied on.
