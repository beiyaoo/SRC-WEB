@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title SRC Websites - Running
if not exist "%~dp0runtime\node.exe" (
  echo [ERROR] Missing runtime\node.exe. Extract the complete folder first.
  if not defined SRC_NO_PAUSE pause
  exit /b 1
)
"%~dp0runtime\node.exe" "%~dp0launcher\start.mjs"
set "SRC_EXIT_CODE=%errorlevel%"
if not "%SRC_EXIT_CODE%"=="0" (
  echo.
  echo 启动失败。请保留窗口中的错误信息，并查看 data\logs 文件夹。
  if not defined SRC_NO_PAUSE pause
)
exit /b %SRC_EXIT_CODE%
