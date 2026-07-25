@echo off
setlocal
cd /d "%~dp0\.."
if "%CHANGYI_WORKER_URL%"=="" echo 请先设置 CHANGYI_WORKER_URL & pause & exit /b 1
if "%CHANGYI_BRIDGE_KEY%"=="" echo 请先设置 CHANGYI_BRIDGE_KEY & pause & exit /b 1
if "%CLI_PROXY_API_KEY%"=="" echo 请先设置 CLI_PROXY_API_KEY & pause & exit /b 1
python -m bridge.runner
pause
