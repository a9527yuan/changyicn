$ErrorActionPreference = "Stop"

$cliProxy = "D:\cliproxy\cli-proxy-api.exe"
$config = "D:\cliproxy\config.yaml"

if (-not (Test-Path -LiteralPath $cliProxy)) {
    throw "CLIProxy executable not found: $cliProxy"
}

if (-not (Test-Path -LiteralPath $config)) {
    throw "CLIProxy config not found: $config"
}

Set-Location -LiteralPath "D:\cliproxy"
& $cliProxy -config $config
