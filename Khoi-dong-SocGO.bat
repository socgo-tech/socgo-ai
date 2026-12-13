@echo off
chcp 65001 >nul
title SocGO AI - Khoi dong tat ca tren may anh Hai
cd /d "%~dp0"
rem Mo 2 chuong trinh nhan viec cua SocGO tren may anh:
rem  1) Antigravity Worker  - nhan phieu code
rem  2) Google AI Runner    - nhan phieu video (AI Flow) va Gemini, dung Chrome dang mo cua anh
start "SocGO Antigravity" cmd /c "%~dp0start-antigravity-worker.bat"
timeout /t 3 >nul
start "SocGO Google AI (Flow)" cmd /c "%~dp0start-google-ai.bat"

rem Tu dang ky chay cung Windows (chi lam 1 lan): bat may la tu chay, anh khong can bam lai
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
if not exist "%STARTUP%\SocGO-tu-khoi-dong.bat" (
  > "%STARTUP%\SocGO-tu-khoi-dong.bat" echo @echo off
  >> "%STARTUP%\SocGO-tu-khoi-dong.bat" echo timeout /t 60 ^>nul
  >> "%STARTUP%\SocGO-tu-khoi-dong.bat" echo call "%~dp0Khoi-dong-SocGO.bat"
  echo Da cai: moi lan bat may, SocGO tu chay sau 1 phut.
)
echo ====================================================
echo   Da mo 2 cua so SocGO. Dung dong 2 cua so do.
echo   Sau ~1 phut, ceo.socgo.vn se bao AI Flow va Antigravity Online.
echo ====================================================
timeout /t 10 >nul
