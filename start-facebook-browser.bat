@echo off
chcp 65001 >nul
title SocGO AI - Dang bai Facebook qua trinh duyet (may anh Hai)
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
echo   Bo dang Facebook dang chay. Claude se tu mo Chrome
echo   va dang bai vao nhom. Dong cua so nay de dung.
echo   Lan dau: chay dang-nhap-facebook.bat truoc.
echo ====================================================
node dist\fbBrowser.js
pause
