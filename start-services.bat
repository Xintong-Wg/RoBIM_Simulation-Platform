@echo off
setlocal

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js and try again.
  pause
  exit /b 1
)

if not exist "%~dp0.venv\Scripts\python.exe" (
  echo Project Python environment was not found.
  echo Create .venv using Python 3.10 or newer.
  echo Then: .venv\Scripts\python.exe -m pip install -r server\requirements.txt
  pause
  exit /b 1
)

if not exist "%~dp0node_modules\vite\bin\vite.js" (
  echo Dependencies are missing. Run npm install in this folder first.
  pause
  exit /b 1
)

start "Scene Builder - Backend" /D "%~dp0" cmd /k "node server\start.js"
start "Scene Builder - Frontend" /D "%~dp0" cmd /k "node node_modules\vite\bin\vite.js --host 0.0.0.0"
