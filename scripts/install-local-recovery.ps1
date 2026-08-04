$ErrorActionPreference = "Stop"

$taskNames = @("Changyi-CLIProxy", "Changyi-ImageBridge", "Changyi-AutoRepair")
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit (New-TimeSpan -Days 365) `
    -MultipleInstances IgnoreNew

foreach ($taskName in $taskNames) {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
    Set-ScheduledTask -TaskName $taskName -Settings $settings | Out-Null
    Enable-ScheduledTask -TaskName $taskName | Out-Null
}

$autoRepair = Get-ScheduledTask -TaskName "Changyi-AutoRepair"
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$repeatTrigger = New-ScheduledTaskTrigger `
    -Once `
    -At ([DateTime]::Today) `
    -RepetitionInterval (New-TimeSpan -Minutes 1) `
    -RepetitionDuration (New-TimeSpan -Days 3650)
Set-ScheduledTask `
    -TaskName "Changyi-AutoRepair" `
    -Trigger @($logonTrigger, $repeatTrigger) | Out-Null

$cliListening = Get-NetTCPConnection `
    -LocalAddress 127.0.0.1 `
    -LocalPort 8317 `
    -State Listen `
    -ErrorAction SilentlyContinue
if (-not $cliListening) {
    Start-ScheduledTask -TaskName "Changyi-CLIProxy"
}

$bridgeProcess = Get-CimInstance Win32_Process `
    -Filter "name = 'powershell.exe' or name = 'python.exe'" `
    -ErrorAction SilentlyContinue |
    Where-Object {
        $_.CommandLine -like "*start-image-bridge.ps1*" -or
        $_.CommandLine -like "*bridge.runner*"
    }
if (-not $bridgeProcess) {
    Start-ScheduledTask -TaskName "Changyi-ImageBridge"
}

Start-ScheduledTask -TaskName "Changyi-AutoRepair"

Get-ScheduledTask -TaskName $taskNames |
    Select-Object TaskName, State,
        @{ Name = "BatterySafe"; Expression = {
            -not $_.Settings.DisallowStartIfOnBatteries -and
            -not $_.Settings.StopIfGoingOnBatteries
        } } |
    Format-Table -AutoSize
