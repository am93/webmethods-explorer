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
Local-folder scanning only: point an instance at a copy of the Integration Server `Packages` folder
(see [docs/LOCAL_FOLDER.md](docs/LOCAL_FOLDER.md)). The app never connects to a server and never modifies the folder.
