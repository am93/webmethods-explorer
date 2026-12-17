@echo off
cd /d "%~dp0..\backend"
.venv\Scripts\python -m app.portable.startup
