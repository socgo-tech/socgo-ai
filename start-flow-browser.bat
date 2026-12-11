@echo off
chcp 65001 >nul
title SocGO AI - Tao video qua AI Flow (may anh Hai)
cd /d "%~dp0"
echo Cap nhat ma nguon moi nhat tu GitHub...
git pull -q origin main
cd worker
if not exist ".env" (
  echo [LOI] Thieu worker\.env. Dung chung file .env voi Antigravity Worker.
  pause
  exit /b 1
)
where claude >nul 2>nul
if errorlevel 1 (
  echo [LOI] Chua cai Claude Code. Mo PowerShell chay: npm install -g @anthropic-ai/claude-code
  pause
  exit /b 1
)
call npm install --no-audit --no-fund
call npm run build
set API_URL=https://ceo.socgo.vn/api
set WORKER_NAME=May-Anh-Hai
echo ====================================================
echo   Bo AI Flow tao video dang chay. Claude se tu mo Chrome
echo   va tao video tren Google Flow. Dong cua so nay de dung.
echo   Lan dau: chay dang-nhap-flow.bat truoc.
echo ====================================================
node dist\flowBrowser.js
pause
