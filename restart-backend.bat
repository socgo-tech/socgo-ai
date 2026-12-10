@echo off
chcp 65001 >nul
cd /d "%~dp0backend"
echo Dang tat backend cu tren cong 4000...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":4000 " ^| findstr LISTENING') do taskkill /PID %%p /F >nul 2>&1
timeout /t 2 /nobreak >nul
echo Dang mo backend moi...
start "SocGO Backend" cmd /k npm run dev
exit
