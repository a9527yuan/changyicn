$ErrorActionPreference = "Stop"

$names = @("Changyi-CLIProxy", "Changyi-ImageBridge", "Changyi-AutoRepair")
foreach ($name in $names) {
    $task = Get-ScheduledTask -TaskName $name -ErrorAction Stop
    if ($task.State -eq "Disabled" -or -not $task.Settings.Enabled) {
        throw "$name must be enabled."
    }
    if ($task.Settings.DisallowStartIfOnBatteries) {
        throw "$name must start on battery power."
    }
    if ($task.Settings.StopIfGoingOnBatteries) {
        throw "$name must not stop on battery power."
    }
    if (-not $task.Settings.StartWhenAvailable) {
        throw "$name must start when Windows becomes available."
    }
    if ($task.Settings.RestartCount -lt 3) {
        throw "$name must restart after failure."
    }
}

$repair = Get-ScheduledTask -TaskName "Changyi-AutoRepair"
$action = @($repair.Actions)[0]
if ([IO.Path]::GetFileName($action.Execute) -ine "wscript.exe" -or
    $action.Arguments -notmatch "repair-local-services-hidden\.vbs") {
    throw "AutoRepair must use the hidden VBS launcher."
}

$repetition = @($repair.Triggers | Where-Object { $_.Repetition.Interval })[0].Repetition
if ($null -eq $repetition -or $repetition.Interval -ne "PT1M") {
    throw "AutoRepair must repeat every minute."
}

$bridgeTask = Get-ScheduledTask -TaskName "Changyi-ImageBridge"
$bridgeAction = @($bridgeTask.Actions)[0]
if ($bridgeAction.Arguments -notmatch "start-image-bridge-resilient\.ps1") {
    throw "ImageBridge must use the resilient startup wrapper."
}

Write-Output "Local recovery scheduled tasks verified."
