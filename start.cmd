@echo off
setlocal
cd /d "%~dp0"
if exist "runtime\python.exe" (
    chcp 65001 >nul
    "runtime\python.exe" -X utf8 -B portable.py
    if errorlevel 1 pause
    exit /b
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-App.ps1"
pause
