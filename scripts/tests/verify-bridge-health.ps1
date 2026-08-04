$ErrorActionPreference = "Stop"

$healthScript = Join-Path (Split-Path -Parent $PSScriptRoot) "bridge-health.ps1"
. $healthScript

function Assert-Equal {
    param($Expected, $Actual, [string]$Message)
    if ($Expected -ne $Actual) {
        throw "$Message. Expected '$Expected', got '$Actual'."
    }
}

$cases = @(
    @{ Cli = $true; Bridge = $true; Heartbeat = "fresh"; Count = 0; Expected = "healthy" },
    @{ Cli = $false; Bridge = $true; Heartbeat = "fresh"; Count = 0; Expected = "start_cli" },
    @{ Cli = $true; Bridge = $false; Heartbeat = "fresh"; Count = 0; Expected = "start_bridge" },
    @{ Cli = $true; Bridge = $true; Heartbeat = "unknown"; Count = 0; Expected = "retry_remote_check" },
    @{ Cli = $true; Bridge = $true; Heartbeat = "stale"; Count = 1; Expected = "retry_remote_check" },
    @{ Cli = $true; Bridge = $true; Heartbeat = "stale"; Count = 2; Expected = "restart_bridge" }
)

foreach ($case in $cases) {
    $actual = Get-ChangyiHealthDecision `
        -CliAlive $case.Cli `
        -BridgeAlive $case.Bridge `
        -Heartbeat $case.Heartbeat `
        -StaleCount $case.Count
    Assert-Equal $case.Expected $actual "Unexpected health decision"
}

$event = Format-ChangyiRepairEvent -Values @{
    decision = "restart_bridge"
    apiKey = "must-not-leak"
    bridgeSecret = "must-not-leak"
    token = "must-not-leak"
    cookie = "must-not-leak"
    authorization = "must-not-leak"
    staleCount = 2
}

if ($event -match "must-not-leak") {
    throw "Repair event leaked a credential."
}
if ($event -notmatch 'decision=restart_bridge' -or $event -notmatch 'staleCount=2') {
    throw "Repair event omitted allowlisted diagnostic fields."
}

Write-Output "Bridge health helpers verified."
