$ErrorActionPreference = "Stop"

$project = "C:\Users\Administrator\Documents\Codex\2026-07-16\files-mentioned-by-the-user-md\work\changyicn-sofa-pipeline"
$python = "C:\Users\Administrator\AppData\Local\Programs\Python\Python312\python.exe"

if (-not (Test-Path -LiteralPath $project)) {
    throw "Bridge project not found: $project"
}

if (-not (Test-Path -LiteralPath $python)) {
    throw "Python executable not found: $python"
}

$mihomoProcess = Get-CimInstance Win32_Process |
    Where-Object {
        $_.Name -eq "ninja-mihomo.exe" -and
        $_.CommandLine -match '(?:^|\s)-f(?:\s|$)'
    } |
    Select-Object -First 1

if ($null -eq $mihomoProcess) {
    throw "No running ninja-mihomo.exe process with a -f runtime config argument was found."
}

$configArgumentPattern = '(?:^|\s)-f\s+(?:"(?<quoted>[^"]+)"|(?<unquoted>\S+))'
$configArgumentMatch = [regex]::Match(
    $mihomoProcess.CommandLine,
    $configArgumentPattern
)
if (-not $configArgumentMatch.Success) {
    throw "Could not parse the -f runtime config path from ninja-mihomo.exe."
}

if ($configArgumentMatch.Groups["quoted"].Success) {
    $mihomoConfigPath = $configArgumentMatch.Groups["quoted"].Value
}
else {
    $mihomoConfigPath = $configArgumentMatch.Groups["unquoted"].Value
}

$mihomoConfig = Get-Content -Raw -LiteralPath $mihomoConfigPath

$externalControllerPattern = '(?m)^external-controller[ \t]*:[ \t]*(?:"(?<double>[^"]*)"|''(?<single>[^'']*)''|(?<plain>[^#\r\n]*?))[ \t]*(?:#.*)?$'
$externalControllerMatch = [regex]::Match(
    $mihomoConfig,
    $externalControllerPattern
)
if (-not $externalControllerMatch.Success) {
    throw "Mihomo runtime config is missing top-level external-controller."
}
if ($externalControllerMatch.Groups["double"].Success) {
    $externalController = $externalControllerMatch.Groups["double"].Value
}
elseif ($externalControllerMatch.Groups["single"].Success) {
    $externalController = $externalControllerMatch.Groups["single"].Value
}
else {
    $externalController = $externalControllerMatch.Groups["plain"].Value.Trim()
}
if ([string]::IsNullOrWhiteSpace($externalController)) {
    throw "Mihomo runtime config has an empty top-level external-controller."
}

$secretPattern = '(?m)^secret[ \t]*:[ \t]*(?:"(?<double>[^"]*)"|''(?<single>[^'']*)''|(?<plain>[^#\r\n]*?))[ \t]*(?:#.*)?$'
$secretMatch = [regex]::Match($mihomoConfig, $secretPattern)
if (-not $secretMatch.Success) {
    throw "Mihomo runtime config is missing top-level secret."
}
if ($secretMatch.Groups["double"].Success) {
    $mihomoSecret = $secretMatch.Groups["double"].Value
}
elseif ($secretMatch.Groups["single"].Success) {
    $mihomoSecret = $secretMatch.Groups["single"].Value
}
else {
    $mihomoSecret = $secretMatch.Groups["plain"].Value.Trim()
}
if ([string]::IsNullOrWhiteSpace($mihomoSecret)) {
    throw "Mihomo runtime config has an empty top-level secret."
}

if ($externalController -notmatch '^https?://') {
    $externalController = "http://$externalController"
}
$env:MIHOMO_CONTROLLER_URL = $externalController
$env:MIHOMO_CONTROLLER_SECRET = $mihomoSecret
$env:CHANGYI_IMAGE_ROUTE_FAILOVER = "true"

$env:CHANGYI_BRIDGE_MAX_WORKERS = "2"
if ([string]::IsNullOrWhiteSpace($env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS)) {
    $env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS = "1800"
}
$env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "false"
$env:CLI_PROXY_IMAGE_MODEL = "gpt-image-2"

Set-Location -LiteralPath $project
& $python -u -m bridge.runner
