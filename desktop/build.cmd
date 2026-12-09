@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"
dotnet build "%ROOT%src\YuShuFang\YuShuFang.csproj" -c Release
if errorlevel 1 (
  echo [YuShuFang] build failed
  exit /b 1
)
echo [YuShuFang] build ok: %ROOT%src\YuShuFang\bin\Release\netcoreapp3.1\YuShuFang.exe
endlocal