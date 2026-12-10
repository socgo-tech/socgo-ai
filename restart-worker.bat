@echo off
title Restart SocGO AI Worker
cd /d "%~dp0worker"
echo Dang tat Worker cu...
taskkill /FI "WINDOWTITLE eq SocGO AI Worker*" /T /F >nul 2>&1
timeout /t 2 /nobreak >nul
echo Dang build lai Worker...
call npm run build
if errorlevel 1 (
  echo BUILD LOI - Worker chua khoi dong lai.
  pause
  exit /b 1
)
start "SocGO AI Worker" cmd /k node dist\index.js
echo Da khoi dong lai Worker.
timeout /t 3 /nobreak >nul
