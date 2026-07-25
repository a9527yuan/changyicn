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
