@echo off
chcp 65001 >nul
title SavdoPOS - to'xtatish
cd /d "%~dp0.."
if not exist ".control" (
  echo Server ishlamayapti ^(yoki allaqachon to'xtatilgan^).
  pause
  exit /b 0
)
powershell -NoProfile -Command "try { $c = Get-Content '.control' -Raw | ConvertFrom-Json; Invoke-RestMethod -Method Post -Uri ('http://127.0.0.1:' + $c.port + '/api/_local/stop') -Body (@{token=$c.token} | ConvertTo-Json) -ContentType 'application/json' | Out-Null; Write-Host 'SavdoPOS to''xtatildi.' } catch { Write-Host 'To''xtatib bo''lmadi:' $_.Exception.Message }"
pause
