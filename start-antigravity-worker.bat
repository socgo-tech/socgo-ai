@echo off
chcp 65001 >nul
title SocGO AI - Antigravity Worker (may anh Hai)
cd /d "%~dp0"
echo Cap nhat ma nguon moi nhat tu GitHub...
git pull -q origin main
cd worker
if not exist ".env" (
  echo [LOI] Thieu worker\.env. Tao file theo huong dan roi chay lai.
  pause
  exit /b 1
)
where agy >nul 2>nul
if errorlevel 1 (
  echo [LOI] Chua cai Antigravity CLI. Mo PowerShell chay: irm https://antigravity.google/cli/install.ps1 ^| iex
  pause
  exit /b 1
)
call npm install --no-audit --no-fund
call npm run build
rem Chi nhan phieu code (Cho Antigravity) tu ceo.socgo.vn, CEO va viec khac do Worker VPS lam
set WORKER_ROLE=antigravity
set API_URL=https://ceo.socgo.vn/api
set WORKER_NAME=May-Anh-Hai-Antigravity
rem Viec code can nhieu thoi gian hon: toi da 30 phut moi phieu
set EXEC_TIMEOUT_MS=1800000
echo ====================================================
echo   Antigravity Worker dang chay. Dong cua so de dung.
echo ====================================================
node dist\index.js
pause
