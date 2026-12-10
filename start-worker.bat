@echo off
title SocGO AI Worker
cd /d "%~dp0worker"
if not exist "node_modules" (
  echo Dang cai dat thu vien Worker lan dau...
  call npm install
)
if not exist "dist\index.js" (
  echo Dang build SocGO AI Worker...
  call npm run build
)
echo ====================================================
echo   SocGO AI Worker — Dang khoi dong...
echo   (Dong cua so nay de dung Worker an toan)
echo ====================================================
node dist\index.js
pause
