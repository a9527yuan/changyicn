$ErrorActionPreference = "Continue"

$cliTask = "Changyi-CLIProxy"
$bridgeTask = "Changyi-ImageBridge"
$bridgeMarker = "bridge.runner"
$RestartCooldownMinutes = 5

. (Join-Path $PSScriptRoot "bridge-health.ps1")

$runtimeDirectory = Join-Path ([IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))) "runtime"
$statePath = Join-Path $runtimeDirectory "bridge-repair-state.json"
$logPath = Join-Path $runtimeDirectory "bridge-repair.log"
New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null

function Write-RepairLog {
    param([hashtable]$Values)
    if ((Test-Path -LiteralPath $logPath) -and (Get-Item -LiteralPath $logPath).Length -ge (2 * 1MB)) {
        Move-Item -LiteralPath $logPath -Destination "$logPath.previous" -Force
    }
    $line = "{0} {1}" -f ([DateTimeOffset]::Now.ToString("o")), (Format-ChangyiRepairEvent -Values $Values)
    Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8
}

$state = [pscustomobject]@{ StaleCount = 0; LastRestartAt = $null }
if (Test-Path -LiteralPath $statePath) {
    try {
        $saved = Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json
        $state.StaleCount = [Math]::Max(0, [int]$saved.StaleCount)
        $state.LastRestartAt = if ($saved.LastRestartAt) { [string]$saved.LastRestartAt } else { $null }
    }
    catch {
        Write-RepairLog @{ decision = "state_reset"; result = "invalid_state" }
    }
}

$cliListening = $null -ne (Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 8317 -State Listen -ErrorAction SilentlyContinue)
$bridgeProcess = @(Get-CimInstance Win32_Process -Filter "name = 'powershell.exe' or name = 'python.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like "*start-image-bridge.ps1*" -or $_.CommandLine -like "*$bridgeMarker*" })
$bridgeAlive = $bridgeProcess.Count -gt 0
$heartbeat = "unknown"

$workerUrl = [Environment]::GetEnvironmentVariable("CHANGYI_WORKER_URL", "User")
$bridgeKey = [Environment]::GetEnvironmentVariable("CHANGYI_BRIDGE_KEY", "User")
if ([string]::IsNullOrWhiteSpace($workerUrl)) { $workerUrl = $env:CHANGYI_WORKER_URL }
if ([string]::IsNullOrWhiteSpace($bridgeKey)) { $bridgeKey = $env:CHANGYI_BRIDGE_KEY }

if ($cliListening -and $bridgeAlive -and -not [string]::IsNullOrWhiteSpace($workerUrl) -and -not [string]::IsNullOrWhiteSpace($bridgeKey)) {
    try {
        $status = Invoke-RestMethod -Method Get -Uri "$($workerUrl.TrimEnd('/'))/api/bridge/status" -Headers @{ "X-Bridge-Key" = $bridgeKey } -TimeoutSec 15
        $heartbeat = if ($status.online -eq $true) { "fresh" } else { "stale" }
    }
    catch {
        $heartbeat = "unknown"
    }
}

if ($heartbeat -eq "stale") { $state.StaleCount = [int]$state.StaleCount + 1 }
elseif ($heartbeat -eq "fresh") { $state.StaleCount = 0 }

$decision = Get-ChangyiHealthDecision -CliAlive $cliListening -BridgeAlive $bridgeAlive -Heartbeat $heartbeat -StaleCount ([int]$state.StaleCount)

$now = [DateTimeOffset]::Now
$lastRestart = $null
if ($state.LastRestartAt) {
    try { $lastRestart = [DateTimeOffset]::Parse($state.LastRestartAt) } catch { $lastRestart = $null }
}
$cooldownActive = $null -ne $lastRestart -and ($now - $lastRestart).TotalMinutes -lt $RestartCooldownMinutes

$action = "none"
$result = "ok"
try {
    switch ($decision) {
        "start_cli" {
            if (-not $cooldownActive) {
                Start-ScheduledTask -TaskName $cliTask -ErrorAction Stop
                $state.LastRestartAt = $now.ToString("o")
                $action = "start_cli"
            } else { $result = "cooldown" }
        }
        "start_bridge" {
            if (-not $cooldownActive) {
                Start-ScheduledTask -TaskName $bridgeTask -ErrorAction Stop
                $state.LastRestartAt = $now.ToString("o")
                $action = "start_bridge"
            } else { $result = "cooldown" }
        }
        "restart_bridge" {
            if (-not $cooldownActive) {
                Stop-ScheduledTask -TaskName $bridgeTask -ErrorAction SilentlyContinue
                $deadline = [DateTimeOffset]::Now.AddSeconds(10)
                do {
                    Start-Sleep -Milliseconds 500
                    $remaining = @(Get-CimInstance Win32_Process -Filter "name = 'powershell.exe' or name = 'python.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like "*start-image-bridge.ps1*" -or $_.CommandLine -like "*$bridgeMarker*" })
                } while ($remaining.Count -gt 0 -and [DateTimeOffset]::Now -lt $deadline)
                Start-ScheduledTask -TaskName $bridgeTask -ErrorAction Stop
                $state.LastRestartAt = $now.ToString("o")
                $state.StaleCount = 0
                $action = "restart_bridge"
            } else { $result = "cooldown" }
        }
    }
}
catch {
    $result = "action_failed"
}

[pscustomobject]@{ StaleCount = [int]$state.StaleCount; LastRestartAt = $state.LastRestartAt } | ConvertTo-Json -Compress | Set-Content -LiteralPath $statePath -Encoding UTF8

Write-RepairLog @{ decision = $decision; cliAlive = $cliListening; bridgeAlive = $bridgeAlive; heartbeat = $heartbeat; staleCount = [int]$state.StaleCount; action = $action; result = $result }
