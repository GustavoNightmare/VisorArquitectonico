@echo off
rem Arranca el visor en http://localhost:8780 (y en la red Wi-Fi para abrirlo desde el celular).
cd /d "%~dp0backend"
if not exist "..\frontend\dist\index.html" (
  echo Compilando el frontend...
  pushd "..\frontend" && call npm run build && popd
)
start "" http://localhost:8780/
uv run uvicorn app.main:create_app --factory --host 0.0.0.0 --port 8780
