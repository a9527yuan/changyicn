Set-StrictMode -Version Latest

function Get-ChangyiHealthDecision {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][bool]$CliAlive,
        [Parameter(Mandatory = $true)][bool]$BridgeAlive,
        [Parameter(Mandatory = $true)]
        [ValidateSet("fresh", "stale", "unknown")]
        [string]$Heartbeat,
        [Parameter(Mandatory = $true)][ValidateRange(0, 2147483647)][int]$StaleCount
    )

    if (-not $CliAlive) { return "start_cli" }
    if (-not $BridgeAlive) { return "start_bridge" }
    if ($Heartbeat -eq "unknown") { return "retry_remote_check" }
    if ($Heartbeat -eq "stale" -and $StaleCount -ge 2) {
        return "restart_bridge"
    }
    if ($Heartbeat -eq "stale") { return "retry_remote_check" }
    return "healthy"
}

function Format-ChangyiRepairEvent {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][hashtable]$Values)

    $allowed = @(
        "decision",
        "cliAlive",
        "bridgeAlive",
        "heartbeat",
        "staleCount",
        "action",
        "result"
    )
    $parts = foreach ($name in $allowed) {
        if ($Values.ContainsKey($name)) {
            $value = [string]$Values[$name]
            $value = $value -replace '[\r\n=]', '_'
            "$name=$value"
        }
    }
    return $parts -join " "
}
