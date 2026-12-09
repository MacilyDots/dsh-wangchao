@echo off
chcp 65001 >nul
setlocal
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\stop-isolated.ps1" -Exe "%~dp0dist\YuShuFang.exe"
endlocal