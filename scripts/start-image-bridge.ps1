$ErrorActionPreference = "Stop"

$project = "C:\Users\Administrator\Documents\Codex\2026-07-16\files-mentioned-by-the-user-md\work\changyicn-sofa-pipeline"
$python = "C:\Users\Administrator\AppData\Local\Programs\Python\Python312\python.exe"

if (-not (Test-Path -LiteralPath $project)) {
    throw "Bridge project not found: $project"
}

if (-not (Test-Path -LiteralPath $python)) {
    throw "Python executable not found: $python"
}

Set-Location -LiteralPath $project
& $python -u -m bridge.runner
