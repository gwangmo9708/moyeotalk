@echo off
setlocal DisableDelayedExpansion
set "setup=%~dp0scripts\install.ps1"
if not exist "%setup%" set "setup=%~dp0install.ps1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%setup%"
if errorlevel 1 (
    echo.
    echo Setup failed. Please check the message above.
    pause
    exit /b 1
)
exit /b 0
