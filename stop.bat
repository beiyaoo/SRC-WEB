@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if not exist "%~dp0runtime\node.exe" (
  echo [ERROR] Missing runtime\node.exe.
  if not defined SRC_NO_PAUSE pause
  exit /b 1
)
"%~dp0runtime\node.exe" "%~dp0launcher\stop.mjs"
set "SRC_EXIT_CODE=%errorlevel%"
if not defined SRC_NO_PAUSE pause
exit /b %SRC_EXIT_CODE%
