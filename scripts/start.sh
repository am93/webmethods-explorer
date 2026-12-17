#!/usr/bin/env bash
# Development launcher: builds nothing, just runs the backend (serves frontend/dist if built).
set -e
cd "$(dirname "$0")/../backend"
exec .venv/bin/python -m app.portable.startup
