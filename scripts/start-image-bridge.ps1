$ErrorActionPreference = "Stop"

$project = "C:\Users\Administrator\Documents\Codex\2026-07-16\files-mentioned-by-the-user-md\work\changyicn-sofa-pipeline"
$python = "C:\Users\Administrator\AppData\Local\Programs\Python\Python312\python.exe"

if (-not (Test-Path -LiteralPath $project)) {
    throw "Bridge project not found: $project"
}

if (-not (Test-Path -LiteralPath $python)) {
    throw "Python executable not found: $python"
}

if ([string]::IsNullOrWhiteSpace($env:CHANGYI_BRIDGE_MAX_WORKERS)) {
    $env:CHANGYI_BRIDGE_MAX_WORKERS = "2"
}
if ([string]::IsNullOrWhiteSpace($env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS)) {
    $env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS = "1800"
}
if ([string]::IsNullOrWhiteSpace($env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY)) {
    $env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "true"
}
if ([string]::IsNullOrWhiteSpace($env:CLI_PROXY_IMAGE_MODEL)) {
    $env:CLI_PROXY_IMAGE_MODEL = "gpt-image-2"
}

Set-Location -LiteralPath $project
& $python -u -m bridge.runner
