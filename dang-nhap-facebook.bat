@echo off
chcp 65001 >nul
title SocGO AI - Dang nhap Facebook cho bo dang bai
cd /d "%~dp0worker"
if not exist "dist\fbBrowser.js" (
  call npm install --no-audit --no-fund
  call npm run build
)
echo Mo Chrome rieng cua SocGO. Dang nhap Facebook (tick "Ghi nho"),
echo xong thi DONG cua so Chrome do roi chay start-facebook-browser.bat
node dist\fbBrowser.js login
timeout /t 5 >nul
