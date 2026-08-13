. (Join-Path $PSScriptRoot "bridge-runtime-config.ps1")

function Get-MihomoConfigPathFromCommandLine {
    param(
        [Parameter(Mandatory = $true)]
        [AllowEmptyString()]
        [string]$CommandLine
    )

    $pattern = '(?:^|\s)-f\s+(?:"(?<quoted>[^"]+)"|(?<unquoted>\S+))'
    $configMatches = [regex]::Matches($CommandLine, $pattern)
    if ($configMatches.Count -ne 1) {
        throw "Could not identify exactly one -f runtime config path from ninja-mihomo.exe."
    }

    $configMatch = $configMatches[0]
    if ($configMatch.Groups["quoted"].Success) {
        return $configMatch.Groups["quoted"].Value
    }
    return $configMatch.Groups["unquoted"].Value
}

function Get-MihomoTopLevelScalar {
    param(
        [Parameter(Mandatory = $true)]
        [AllowEmptyString()]
        [string]$Yaml,

        [Parameter(Mandatory = $true)]
        [ValidateSet("external-controller", "secret")]
        [string]$Name
    )

    $fieldPattern = (
        '(?m)^' +
        [regex]::Escape($Name) +
        '[ \t]*:(?<raw>[^\r\n]*)(?:\r)?$'
    )
    $fieldMatches = [regex]::Matches($Yaml, $fieldPattern)
    if ($fieldMatches.Count -eq 0) {
        throw "Mihomo runtime config is missing top-level $Name."
    }
    if ($fieldMatches.Count -ne 1) {
        throw "Mihomo runtime config has multiple top-level $Name values; refusing ambiguous config."
    }

    $text = $fieldMatches[0].Groups["raw"].Value.Trim()
    if ([string]::IsNullOrWhiteSpace($text)) {
        throw "Mihomo runtime config has an empty top-level $Name."
    }

    if ($text.StartsWith('"')) {
        $doublePattern = '^(?<json>"(?:[^"\\\x00-\x1F]|\\["\\/bfnrt]|\\u[0-9A-Fa-f]{4})*")(?:(?:[ \t]+#.*)|[ \t]*)$'
        $doubleMatch = [regex]::Match($text, $doublePattern)
        if (-not $doubleMatch.Success) {
            throw "Cannot reliably parse top-level $Name as a double-quoted YAML scalar."
        }
        try {
            $value = ConvertFrom-Json -InputObject $doubleMatch.Groups["json"].Value
        }
        catch {
            throw "Cannot reliably parse top-level $Name as a double-quoted YAML scalar."
        }
    }
    elseif ($text.StartsWith("'")) {
        $singlePattern = "^'(?<value>(?:[^']|'')*)'(?:(?:[ \t]+#.*)|[ \t]*)`$"
        $singleMatch = [regex]::Match($text, $singlePattern)
        if (-not $singleMatch.Success) {
            throw "Cannot reliably parse top-level $Name as a single-quoted YAML scalar."
        }
        $value = $singleMatch.Groups["value"].Value.Replace("''", "'")
    }
    else {
        if ($text.StartsWith("|") -or $text.StartsWith(">")) {
            throw "Cannot reliably parse top-level $Name from a YAML block scalar."
        }

        $unsupportedFirstCharacters = @(
            "#", "[", "]", "{", "}", ",", "&", "*", "!", "%", "@", "``"
        )
        if ($unsupportedFirstCharacters -contains [string]$text[0]) {
            throw "Cannot reliably parse top-level $Name as a plain YAML scalar."
        }
        if ($text -match '^(?:-|:|\?)(?:$|[ \t])') {
            throw "Cannot reliably parse top-level $Name as a plain YAML scalar."
        }
        if ($text -match ':[ \t]') {
            throw "Cannot reliably parse top-level $Name as a plain YAML scalar."
        }

        $value = [regex]::Replace($text, '[ \t]+#.*$', '').TrimEnd()
    }

    if ([string]::IsNullOrWhiteSpace([string]$value)) {
        throw "Mihomo runtime config has an empty top-level $Name."
    }
    return [string]$value
}

function Resolve-MihomoRuntimeConfig {
    param(
        [Parameter(Mandatory = $true)]
        [AllowEmptyCollection()]
        [object[]]$Processes,

        [Parameter(Mandatory = $true)]
        [scriptblock]$ReadConfig
    )

    $validCandidates = @()
    foreach ($process in @($Processes)) {
        if (
            $null -eq $process -or
            $process.Name -ne "ninja-mihomo.exe" -or
            [string]::IsNullOrWhiteSpace([string]$process.CommandLine) -or
            $process.CommandLine -notmatch '(?:^|\s)-f(?:\s|$)'
        ) {
            continue
        }

        $configPaths = @()
        try {
            $configPaths += Get-MihomoConfigPathFromCommandLine `
                -CommandLine $process.CommandLine
        }
        catch {
            continue
        }
        try {
            $dataMatches = [regex]::Matches(
                $process.CommandLine,
                '(?:^|\s)-d\s+(?:"(?<q>[^"]+)"|(?<u>\S+))'
            )
            if ($dataMatches.Count -ne 1) { throw "invalid -d" }
            $dataDirectory = if ($dataMatches[0].Groups["q"].Success) {
                $dataMatches[0].Groups["q"].Value
            } else { $dataMatches[0].Groups["u"].Value }
            $persistentConfig = Join-Path `
                -Path $dataDirectory `
                -ChildPath "config.yaml"
            if ($configPaths -notcontains $persistentConfig) {
                $configPaths += $persistentConfig
            }
        }
        catch {
        }

        foreach ($configPath in $configPaths) {
            try {
                $yaml = [string](& $ReadConfig $configPath)
                if ([string]::IsNullOrWhiteSpace($yaml)) {
                    throw "Mihomo config could not be read."
                }

                $controllerUrl = Get-MihomoTopLevelScalar `
                    -Yaml $yaml `
                    -Name "external-controller"
                $secret = Get-MihomoTopLevelScalar -Yaml $yaml -Name "secret"
                if ($controllerUrl -notmatch '^https?://') {
                    $controllerUrl = "http://$controllerUrl"
                }

                $validCandidates += [pscustomobject]@{
                    ConfigPath = $configPath
                    ControllerUrl = $controllerUrl
                    Secret = $secret
                }
                break
            }
            catch {
                continue
            }
        }
    }

    if ($validCandidates.Count -eq 0) {
        throw "No valid ninja-mihomo.exe runtime config was found after validating all candidates."
    }
    if ($validCandidates.Count -ne 1) {
        throw "Multiple valid ninja-mihomo.exe runtime configs were found; refusing ambiguous startup."
    }
    return $validCandidates[0]
}

function Resolve-BridgePythonPath {
    if (-not [string]::IsNullOrWhiteSpace($env:CHANGYI_PYTHON)) {
        if (-not (Test-Path -LiteralPath $env:CHANGYI_PYTHON -PathType Leaf)) {
            throw "CHANGYI_PYTHON does not point to a Python executable."
        }
        return (Resolve-Path -LiteralPath $env:CHANGYI_PYTHON).Path
    }

    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $knownPython = Join-Path `
            -Path $env:LOCALAPPDATA `
            -ChildPath "Programs\Python\Python312\python.exe"
        if (Test-Path -LiteralPath $knownPython -PathType Leaf) {
            return (Resolve-Path -LiteralPath $knownPython).Path
        }
    }

    $pythonCommands = @(
        Get-Command -Name "python.exe" `
            -CommandType Application `
            -ErrorAction SilentlyContinue
    )
    if ($pythonCommands.Count -eq 0) {
        throw "Python executable not found via CHANGYI_PYTHON, LOCALAPPDATA, or PATH."
    }
    return $pythonCommands[0].Source
}

function Enter-BridgeMutex {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name
    )

    $mutex = [System.Threading.Mutex]::new($false, $Name)
    $acquired = $false
    try {
        try {
            $acquired = $mutex.WaitOne(0, $false)
        }
        catch [System.Threading.AbandonedMutexException] {
            $acquired = $true
        }

        if (-not $acquired) {
            throw "Another Changyi image bridge instance is already running."
        }
        return $mutex
    }
    catch {
        if (-not $acquired) {
            $mutex.Dispose()
        }
        throw
    }
}

function Exit-BridgeMutex {
    param(
        [Parameter(Mandatory = $true)]
        [System.Threading.Mutex]$Mutex
    )

    try {
        $Mutex.ReleaseMutex()
    }
    finally {
        $Mutex.Dispose()
    }
}

function Save-BridgeEnvironment {
    $names = @(
        "MIHOMO_CONTROLLER_URL",
        "MIHOMO_CONTROLLER_SECRET",
        "CHANGYI_IMAGE_ROUTE_FAILOVER",
        "CHANGYI_BRIDGE_MAX_WORKERS",
        "CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS",
        "CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY",
        "CLI_PROXY_IMAGE_MODEL"
    )

    foreach ($name in $names) {
        $item = Get-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
        [pscustomobject]@{
            Name = $name
            Exists = $null -ne $item
            Value = if ($null -ne $item) { $item.Value } else { $null }
        }
    }
}

function Restore-BridgeEnvironment {
    param(
        [Parameter(Mandatory = $true)]
        [object[]]$Snapshot
    )

    foreach ($item in $Snapshot) {
        if ($item.Exists) {
            Set-Item -LiteralPath "Env:$($item.Name)" -Value $item.Value
        }
        else {
            Remove-Item `
                -LiteralPath "Env:$($item.Name)" `
                -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-BridgeEnvironmentScope {
    param(
        [Parameter(Mandatory = $true)]
        [string]$ControllerUrl,

        [Parameter(Mandatory = $true)]
        [string]$Secret,

        [Parameter(Mandatory = $true)]
        [scriptblock]$Operation
    )

    $environmentSnapshot = @(Save-BridgeEnvironment)
    try {
        $env:MIHOMO_CONTROLLER_URL = $ControllerUrl
        $env:MIHOMO_CONTROLLER_SECRET = $Secret
        $env:CHANGYI_IMAGE_ROUTE_FAILOVER = "true"

        Set-BridgeConcurrencyEnvironment
        if (
            [string]::IsNullOrWhiteSpace(
                $env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS
            )
        ) {
            $env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS = "1800"
        }
        $env:CLI_PROXY_IMAGE_MODEL = "gpt-image-2"

        & $Operation
    }
    finally {
        Restore-BridgeEnvironment -Snapshot $environmentSnapshot
    }
}

function Invoke-BridgeMutexScope {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name,

        [Parameter(Mandatory = $true)]
        [scriptblock]$Operation
    )

    $bridgeMutex = Enter-BridgeMutex -Name $Name
    try {
        & $Operation
    }
    finally {
        Exit-BridgeMutex -Mutex $bridgeMutex
    }
}

# STARTUP ENTRYPOINT
$ErrorActionPreference = "Stop"

Invoke-BridgeMutexScope -Name "Global\ChangyiImageBridge" -Operation {
    $project = [IO.Path]::GetFullPath(
        (Join-Path -Path $PSScriptRoot -ChildPath "..")
    )
    $python = Resolve-BridgePythonPath

    if (-not (Test-Path -LiteralPath $project -PathType Container)) {
        throw "Bridge project not found: $project"
    }

    $mihomoProcesses = @(
        Get-CimInstance Win32_Process |
            Where-Object {
                $_.Name -eq "ninja-mihomo.exe" -and
                $_.CommandLine -match '(?:^|\s)-f(?:\s|$)'
            }
    )
    $mihomoRuntime = Resolve-MihomoRuntimeConfig `
        -Processes $mihomoProcesses `
        -ReadConfig {
            param($Path)
            Get-Content -Raw -LiteralPath $Path
        }

    Invoke-BridgeEnvironmentScope `
        -ControllerUrl $mihomoRuntime.ControllerUrl `
        -Secret $mihomoRuntime.Secret `
        -Operation {
            Set-Location -LiteralPath $project
            & $python -u -m bridge.runner
        }
    }
