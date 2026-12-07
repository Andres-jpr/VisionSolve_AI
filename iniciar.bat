@echo off
title VisionSolve AI
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo Creando entorno virtual...
    python -m venv .venv
    .venv\Scripts\pip.exe install -r requirements.txt
)

echo Iniciando servidor VisionSolve AI en http://localhost:8765 ...
start "" "http://localhost:8765"
.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8765
