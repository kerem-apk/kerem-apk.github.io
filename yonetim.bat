@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"

set "PYTHON_EXE="

for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*") do (
    if exist "%%~D\python.exe" (
        "%%~D\python.exe" --version >nul 2>&1
        if !errorlevel! equ 0 set "PYTHON_EXE=%%~D\python.exe"
    )
)

if not defined PYTHON_EXE (
    if exist "%LOCALAPPDATA%\Python\bin\python.exe" (
        "%LOCALAPPDATA%\Python\bin\python.exe" --version >nul 2>&1
        if !errorlevel! equ 0 set "PYTHON_EXE=%LOCALAPPDATA%\Python\bin\python.exe"
    )
)

if not defined PYTHON_EXE (
    for /d %%D in ("C:\Python3*" "%ProgramFiles%\Python3*") do (
        if exist "%%~D\python.exe" (
            "%%~D\python.exe" --version >nul 2>&1
            if !errorlevel! equ 0 set "PYTHON_EXE=%%~D\python.exe"
        )
    )
)

if not defined PYTHON_EXE (
    python --version >nul 2>&1
    if !errorlevel! equ 0 set "PYTHON_EXE=python"
)

if not defined PYTHON_EXE (
    echo [HATA] Python 3 bulunamadi. Lutfen Python 3 kurulu oldugundan emin olun.
    pause
    exit /b 1
)

"%PYTHON_EXE%" "%~dp0admin\server.py" %*
if errorlevel 1 (
    echo.
    echo Sunucu bir hata ile sonlandi.
    pause
)
