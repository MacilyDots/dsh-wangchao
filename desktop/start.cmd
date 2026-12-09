@echo off
chcp 65001 >nul
setlocal
set "EXE=%~dp0dist\YuShuFang.exe"
if not exist "%EXE%" (
  echo [YuShuFang] dist executable not found. Run publish.cmd first.
  exit /b 1
)
start "" "%EXE%"
endlocal