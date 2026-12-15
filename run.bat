@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install Node.js, then run this file again.
  pause
  exit /b 1
)
echo Fallen Honor: Broken Valor
echo Starting the local game server...
echo Select Demo mode from the title screen to load the optional showcase map.
node serve.mjs --open
