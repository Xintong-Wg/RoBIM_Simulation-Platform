@echo off
setlocal

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js and try again.
  pause
  exit /b 1
)

if not exist "%~dp0node_modules\vite\bin\vite.js" (
  echo Dependencies are missing. Run npm install in this folder first.
  pause
  exit /b 1
)

start "Scene Builder - Backend" /D "%~dp0" cmd /k "node server\index.js"
start "Scene Builder - Frontend" /D "%~dp0" cmd /k "node node_modules\vite\bin\vite.js --host 0.0.0.0"
