$ErrorActionPreference = "Stop"

$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$mihomo = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq "ninja-mihomo.exe" -and $_.CommandLine -match '(?:^|\s)-f(?:\s|$)' })

if ($mihomo.Count -gt 0) {
    & (Join-Path $PSScriptRoot "start-image-bridge.ps1")
    exit $LASTEXITCODE
}

$python = $env:CHANGYI_PYTHON
if ([string]::IsNullOrWhiteSpace($python)) {
    $knownPython = Join-Path $env:LOCALAPPDATA "Programs\Python\Python312\python.exe"
    if (Test-Path -LiteralPath $knownPython -PathType Leaf) { $python = $knownPython }
    else { $python = (Get-Command python.exe -CommandType Application).Source }
}

$mutex = [System.Threading.Mutex]::new($false, "Global\ChangyiImageBridge")
$acquired = $false
try {
    try { $acquired = $mutex.WaitOne(0, $false) }
    catch [System.Threading.AbandonedMutexException] { $acquired = $true }
    if (-not $acquired) { throw "Another Changyi image bridge instance is already running." }

    $env:CHANGYI_IMAGE_ROUTE_FAILOVER = "false"
    $env:CHANGYI_BRIDGE_MAX_WORKERS = "2"
    $env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS = "1800"
    $env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "false"
    $env:CLI_PROXY_IMAGE_MODEL = "gpt-image-1.5"
    Set-Location -LiteralPath $project
    & $python -u -m bridge.runner
    exit $LASTEXITCODE
}
finally {
    if ($acquired) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
