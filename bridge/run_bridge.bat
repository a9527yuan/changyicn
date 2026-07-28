@echo off
setlocal
cd /d "%~dp0\.."
if "%CHANGYI_BRIDGE_MAX_WORKERS%"=="" set "CHANGYI_BRIDGE_MAX_WORKERS=2"
if "%CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS%"=="" set "CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS=1800"
if "%CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY%"=="" set "CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY=true"
if "%CLI_PROXY_IMAGE_MODEL%"=="" set "CLI_PROXY_IMAGE_MODEL=gpt-image-2"
if "%CHANGYI_WORKER_URL%"=="" echo 请先设置 CHANGYI_WORKER_URL & pause & exit /b 1
if "%CHANGYI_BRIDGE_KEY%"=="" echo 请先设置 CHANGYI_BRIDGE_KEY & pause & exit /b 1
if "%CLI_PROXY_API_KEY%"=="" echo 请先设置 CLI_PROXY_API_KEY & pause & exit /b 1
python -u -m bridge.runner
pause
