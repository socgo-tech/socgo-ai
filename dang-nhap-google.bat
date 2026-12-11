@echo off
chcp 65001 >nul
title SocGO AI - Dang nhap Email Google cho Gemini & AI Flow
cd /d "%~dp0worker"
if not exist "dist\flowBrowser.js" (
  call npm install --no-audit --no-fund
  call npm run build
)
echo Mo Chrome rieng cua SocGO (mo san 2 tab Gemini va Google Flow).
echo Anh dang nhap bang tai khoan Email Google 1 lan (tick Ghi nho),
echo sau do DONG cua so Chrome do roi chay start-google-ai.bat
node dist\flowBrowser.js login
timeout /t 5 >nul
