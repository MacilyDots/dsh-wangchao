@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"
dotnet build "%ROOT%tests\LogicTests\LogicTests.csproj" -c Release
if errorlevel 1 exit /b 1
"%ROOT%tests\LogicTests\bin\Release\netcoreapp3.1\LogicTests.exe" --out "%ROOT%evidence\R1\test-results.json"
endlocal