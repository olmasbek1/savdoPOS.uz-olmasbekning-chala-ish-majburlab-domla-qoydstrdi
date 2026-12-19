@echo off
chcp 65001 >nul
title SavdoPOS
cd /d "%~dp0.."
echo ========================================================
echo   SavdoPOS ishga tushirilmoqda...
echo ========================================================
echo.
if exist "node\node.exe" (
  set "NODE=node\node.exe"
) else (
  where node >nul 2>nul
  if errorlevel 1 (
    echo [XATO] "node" papkasi topilmadi. Zip faylni to'liq oching va papkani buzmang.
    pause
    exit /b 1
  )
  set "NODE=node"
)
echo Bu oynani yopmang - dastur shu oyna ochiq turganda ishlaydi.
echo (Oynasiz ishlatish uchun SavdoPOS.vbs ni ishlating.)
echo.
%NODE% backend\app.js
echo.
echo Server to'xtadi. Kutilmagan bo'lsa, yuqoridagi xabarni o'qing.
pause
