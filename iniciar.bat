@echo off
setlocal
title VisionSolve AI
cd /d "%~dp0"

:: 1. Detectar Python 3.10+ (python, py -3, o ruta local estandar)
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
    if exist "%LocalAppData%\Programs\Python\Python312\python.exe" (
        set "PY_CMD=%LocalAppData%\Programs\Python\Python312\python.exe"
    )
)

:: 2. Si no hay Python, descargarlo e instalarlo automaticamente
if "%PY_CMD%"=="" (
    echo No se detecto Python 3.10+. Descargando e instalando Python 3.12 automaticamente...
    echo ^(Esto solo ocurre una vez y no requiere permisos de administrador^)
    set "PY_INSTALLER=%TEMP%\python-3.12.10-amd64.exe"
    curl.exe -L --progress-bar -o "%TEMP%\python-3.12.10-amd64.exe" "https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe"
    if errorlevel 1 (
        echo [ERROR] No se pudo descargar Python. Revisa tu conexion a internet.
        pause
        exit /b 1
    )
    echo Instalando Python 3.12...
    "%TEMP%\python-3.12.10-amd64.exe" /passive InstallAllUsers=0 PrependPath=1 Include_test=0
    del /q "%TEMP%\python-3.12.10-amd64.exe" >nul 2>&1

    if exist "%LocalAppData%\Programs\Python\Python312\python.exe" (
        set "PY_CMD=%LocalAppData%\Programs\Python\Python312\python.exe"
    ) else (
        echo [ERROR] La instalacion de Python no se completo correctamente.
        pause
        exit /b 1
    )
)

:: 3. Crear entorno virtual si no existe
if not exist ".venv\Scripts\python.exe" (
    echo Creando entorno virtual...
    if "%PY_CMD%"=="py -3" (
        py -3 -m venv .venv
    ) else (
        "%PY_CMD%" -m venv .venv
    )
    if errorlevel 1 (
        echo [ERROR] No se pudo crear el entorno virtual .venv.
        pause
        exit /b 1
    )
)

:: 4. Verificar que las dependencias esten instaladas; si faltan, instalarlas
.venv\Scripts\python.exe -c "import fastapi, uvicorn, httpx, dotenv" >nul 2>&1
if errorlevel 1 (
    echo Instalando dependencias necesarias ^(solo la primera vez^)...
    .venv\Scripts\python.exe -m pip install --upgrade pip
    .venv\Scripts\python.exe -m pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Fallo la instalacion de dependencias. Revisa tu conexion a internet.
        pause
        exit /b 1
    )
)

:: 5. Esperar en segundo plano a que el puerto 8765 este listo y luego abrir el navegador
echo Iniciando servidor VisionSolve AI en http://localhost:8765 ...
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for ($i=0; $i -lt 30; $i++) { try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', 8765); $c.Close(); Start-Process 'http://localhost:8765'; break } catch { Start-Sleep -Milliseconds 500 } }"

:: 6. Iniciar el servidor
.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8765
if errorlevel 1 (
    echo.
    echo [ERROR] El servidor se detuvo con un error.
    pause
)
