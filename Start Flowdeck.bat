@echo off
title Flowdeck
cd /d "%~dp0"

where python >nul 2>nul
if %errorlevel%==0 (
  python server.py --open
  if errorlevel 1 pause
  goto :eof
)

where py >nul 2>nul
if %errorlevel%==0 (
  py -3 server.py --open
  if errorlevel 1 pause
  goto :eof
)

echo.
echo   Flowdeck needs Python 3 to run.
echo   Install it from https://www.python.org/downloads/ (tick "Add python.exe to PATH"),
echo   then double-click this file again.
echo.
pause
