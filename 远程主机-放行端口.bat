@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo 请只在远程主机执行本脚本。仅放行本包的三个网站 TCP 端口。
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launcher\firewall.ps1"
if errorlevel 1 pause
