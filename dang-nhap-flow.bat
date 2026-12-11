@echo off
chcp 65001 >nul
title SocGO AI - Dang nhap Google Flow (may anh Hai)
cd /d "%~dp0worker"
if not exist "dist\flowBrowser.js" (
  call npm install --no-audit --no-fund
  call npm run build
)
echo Mo Chrome rieng cua SocGO tai trang Google Flow (labs.google/fx/tools/flow).
echo Dang nhap tai khoan Google (tick Ghi nho), sau do DONG cua so Chrome do roi chay start-flow-browser.bat
node dist\flowBrowser.js login
timeout /t 5 >nul
