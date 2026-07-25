$ErrorActionPreference = "Continue"

$cliTask = "Changyi-CLIProxy"
$bridgeTask = "Changyi-ImageBridge"
$bridgeMarker = "start-image-bridge.ps1"

$cliListening = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 8317 -State Listen -ErrorAction SilentlyContinue
if (-not $cliListening) {
    Start-ScheduledTask -TaskName $cliTask -ErrorAction SilentlyContinue
}

$bridgeProcess = Get-CimInstance Win32_Process -Filter "name = 'powershell.exe' or name = 'python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*$bridgeMarker*" -or $_.CommandLine -like "*bridge.runner*" }

if (-not $bridgeProcess) {
    Start-ScheduledTask -TaskName $bridgeTask -ErrorAction SilentlyContinue
}
