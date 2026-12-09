@echo off
rem Monei Finance - double-click to start. Keep this window open while you use the app.
rem (If "Start with Windows" is on, Monei already runs in the background and this just opens it.)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org and run this again.
  pause
  exit /b 1
)
curl -s -o nul http://127.0.0.1:8810/api/auth/status >nul 2>nul
if not errorlevel 1 (
  echo Monei Finance is already running. Opening it...
  start "" http://127.0.0.1:8810
  exit /b 0
)
if not exist node_modules (
  echo First run: installing dependencies...
  call npm install --omit=dev
)
start "" http://127.0.0.1:8810
node src\server.js
pause
