@echo off
setlocal
title VisionSolve AI
cd /d "%~dp0"

:: 1. Detectar Python (python o py -3)
set "PY_CMD="
where python >nul 2>&1
if %errorlevel%==0 (
    python -c "import sys; assert sys.version_info >= (3, 10)" >nul 2>&1
    if %errorlevel%==0 set "PY_CMD=python"
)

if "%PY_CMD%"=="" (
    where py >nul 2>&1
    if %errorlevel%==0 (
        py -3 -c "import sys; assert sys.version_info >= (3, 10)" >nul 2>&1
        if %errorlevel%==0 set "PY_CMD=py -3"
    )
)

if "%PY_CMD%"=="" (
    echo [ERROR] No se encontro Python 3.10 o superior en el sistema.
    echo Descargalo desde https://www.python.org/downloads/
    echo IMPORTANTE: Marca la casilla "Add Python to PATH" al instalar.
    echo.
    pause
    exit /b 1
)

:: 2. Crear entorno virtual si no existe
if not exist ".venv\Scripts\python.exe" (
    echo Creando entorno virtual...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo [ERROR] No se pudo crear el entorno virtual .venv.
        pause
        exit /b 1
    )
)

:: 3. Verificar que las dependencias esten instaladas; si faltan, instalarlas
.venv\Scripts\python.exe -c "import fastapi, uvicorn, httpx, dotenv" >nul 2>&1
if errorlevel 1 (
    echo Instalando dependencias necesarias ^(esto solo toma unos segundos la primera vez^)...
    .venv\Scripts\python.exe -m pip install --upgrade pip
    .venv\Scripts\python.exe -m pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Fallo la instalacion de dependencias. Revisa tu conexion a internet.
        pause
        exit /b 1
    )
)

:: 4. Esperar en segundo plano a que el puerto 8765 este listo y luego abrir el navegador
echo Iniciando servidor VisionSolve AI en http://localhost:8765 ...
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for ($i=0; $i -lt 30; $i++) { try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', 8765); $c.Close(); Start-Process 'http://localhost:8765'; break } catch { Start-Sleep -Milliseconds 500 } }"

:: 5. Iniciar el servidor
.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8765
if errorlevel 1 (
    echo.
    echo [ERROR] El servidor se detuvo con un error.
    pause
)
