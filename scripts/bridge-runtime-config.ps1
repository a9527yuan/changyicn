function Set-BridgeConcurrencyEnvironment {
    $maxWorkers = $env:CHANGYI_BRIDGE_MAX_WORKERS
    if ([string]::IsNullOrWhiteSpace($maxWorkers)) {
        $maxWorkers = "3"
    }
    elseif ($maxWorkers -cnotin @("1", "2", "3")) {
        throw "CHANGYI_BRIDGE_MAX_WORKERS must be exactly 1, 2, or 3."
    }

    $adaptive = $env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY
    if ([string]::IsNullOrWhiteSpace($adaptive)) {
        $adaptive = "true"
    }
    elseif ($adaptive -cnotin @("true", "false")) {
        throw "CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY must be exactly true or false."
    }

    $env:CHANGYI_BRIDGE_MAX_WORKERS = $maxWorkers
    $env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = $adaptive
}