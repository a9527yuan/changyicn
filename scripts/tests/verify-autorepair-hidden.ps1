$ErrorActionPreference = "Stop"

$task = Get-ScheduledTask -TaskName "Changyi-AutoRepair"
$action = @($task.Actions)[0]
$executeName = [IO.Path]::GetFileName($action.Execute)

if ($executeName -ine "wscript.exe") {
    throw "Changyi-AutoRepair must use wscript.exe, found: $($action.Execute)"
}

if ($action.Arguments -notmatch "repair-local-services-hidden\.vbs") {
    throw "Changyi-AutoRepair must launch repair-local-services-hidden.vbs"
}

Write-Output "Changyi-AutoRepair uses an invisible WScript launcher."

$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
$repairPath = Join-Path $project "scripts\repair-local-services.ps1"
$repair = Get-Content -Raw -LiteralPath $repairPath

$requiredFragments = @(
    "bridge-health.ps1",
    "bridge-repair-state.json",
    "bridge-repair.log",
    "Get-ChangyiHealthDecision",
    "RestartCooldownMinutes",
    "StaleCount",
    "Stop-ScheduledTask",
    "Start-ScheduledTask"
)
foreach ($fragment in $requiredFragments) {
    if (-not $repair.Contains($fragment)) {
        throw "AutoRepair script is missing required recovery behavior: $fragment"
    }
}

if ($repair -notmatch '2\s*\*\s*1MB') {
    throw "AutoRepair log must rotate at 2 MiB."
}

Write-Output "Changyi-AutoRepair recovery policy verified."
