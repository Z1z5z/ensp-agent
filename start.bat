@echo off
chcp 65001 >nul
cd /d "%~dp0"
title eNSP Manager

echo.
echo   ============================================
echo     eNSP Manager
echo   ============================================
echo.
echo   Starting local server...
echo.

node server.js

if errorlevel 1 (
  echo.
  echo   [ERROR] Server failed to start.
  echo   Please make sure Node.js is installed: https://nodejs.org
  echo.
  pause
)
