@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"
set "DIST=%ROOT%dist"
dotnet publish "%ROOT%src\YuShuFang\YuShuFang.csproj" -c Release -o "%DIST%"
if errorlevel 1 (
  echo [YuShuFang] publish failed
  exit /b 1
)
if not exist "%DIST%\data" mkdir "%DIST%\data"
copy /Y "%ROOT%data\*.json" "%DIST%\data\" >nul
echo [YuShuFang] publish ok: %DIST%\YuShuFang.exe
endlocal