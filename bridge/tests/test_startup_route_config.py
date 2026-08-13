import base64
import json
from pathlib import Path
import re
import tempfile
import subprocess
import sys
import unittest
import uuid


ROOT = Path(__file__).resolve().parents[2]
START_SCRIPT = ROOT / "scripts" / "start-image-bridge.ps1"
RESILIENT_SCRIPT = ROOT / "scripts" / "start-image-bridge-resilient.ps1"
RUNTIME_CONFIG_SCRIPT = ROOT / "scripts" / "bridge-runtime-config.ps1"
RUN_BRIDGE = ROOT / "bridge" / "run_bridge.bat"
ENTRYPOINT_MARKER = "# STARTUP ENTRYPOINT"


def encode_powershell(script):
    return base64.b64encode(script.encode("utf-16le")).decode("ascii")


def powershell_json(value):
    payload = base64.b64encode(json.dumps(value).encode("utf-8")).decode("ascii")
    return (
        "[Text.Encoding]::UTF8.GetString("
        f"[Convert]::FromBase64String('{payload}')) | ConvertFrom-Json"
    )


class StartupRouteConfigTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = START_SCRIPT.read_text(encoding="utf-8")
        cls.resilient_source = RESILIENT_SCRIPT.read_text(encoding="utf-8")
        cls.runtime_config_source = RUNTIME_CONFIG_SCRIPT.read_text(
            encoding="utf-8"
        )
        cls.batch = RUN_BRIDGE.read_text(encoding="utf-8")
        main_functions = (
            cls.source.split(ENTRYPOINT_MARKER, 1)[0]
            if ENTRYPOINT_MARKER in cls.source
            else ""
        )
        cls.functions = main_functions.replace(
            '. (Join-Path $PSScriptRoot "bridge-runtime-config.ps1")\n\n',
            "",
            1,
        )

    def run_powershell(self, body, timeout=15):
        body = "\n".join(line.strip() for line in body.splitlines())
        script = (
            "$ErrorActionPreference = 'Stop'\n"
            "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n"
            '. ".\\scripts\\bridge-runtime-config.ps1"\n'
            f"{self.functions}\n{body}\n"
        )
        script_path = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", suffix=".ps1", encoding="utf-8-sig", delete=False) as script_file:
                script_file.write(script)
                script_path = Path(script_file.name)
            result = subprocess.run(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(script_path),
                ],
                cwd=ROOT,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=timeout,
            )
        finally:
            if script_path is not None:
                script_path.unlink(missing_ok=True)
        return (
            result.returncode,
            result.stdout.decode("utf-8-sig", errors="replace"),
            result.stderr.decode("utf-8-sig", errors="replace"),
        )

    def run_json(self, body):
        returncode, stdout, stderr = self.run_powershell(body)
        self.assertEqual(0, returncode, stderr)
        return json.loads(stdout.strip().splitlines()[-1])

    def run_runtime_powershell(self, body):
        script = (
            "$ErrorActionPreference = 'Stop'\n"
            "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n"
            f"{self.runtime_config_source}\n{body}\n"
        )
        result = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-EncodedCommand",
                encode_powershell(script),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=15,
        )
        return (
            result.returncode,
            result.stdout.decode("utf-8-sig", errors="replace"),
            result.stderr.decode("utf-8-sig", errors="replace"),
        )

    def run_runtime_json(self, body):
        returncode, stdout, stderr = self.run_runtime_powershell(body)
        self.assertEqual(0, returncode, stderr)
        return json.loads(stdout.strip().splitlines()[-1])

    def test_yaml_scalar_parser_executes_strict_success_and_failure_matrix(self):
        valid = [
            ("external-controller: 127.0.0.1:9090", "external-controller",
             "127.0.0.1:9090"),
            ("secret: abc#def", "secret", "abc#def"),
            ("secret: abc#def # comment", "secret", "abc#def"),
            (r'secret: "line\nquote\"\u0023"', "secret", 'line\nquote"#'),
            ("secret: 'it''s-safe'", "secret", "it's-safe"),
            ('secret: "abc#def" # comment', "secret", "abc#def"),
        ]
        invalid = [
            ("secret: |", "secret"),
            ("secret: >-", "secret"),
            ('secret: "unterminated', "secret"),
            (r'secret: "bad\q"', "secret"),
            ("secret: 'unterminated", "secret"),
            ('secret: "ok"junk', "secret"),
            ("secret: [one, two]", "secret"),
            ("secret: a\nsecret: b", "secret"),
            ("external-controller: localhost:9090", "secret"),
            ("secret: # comment only", "secret"),
        ]
        data = {
            "valid": [
                {"yaml": yaml, "name": name} for yaml, name, _ in valid
            ],
            "invalid": [
                {"yaml": yaml, "name": name} for yaml, name in invalid
            ],
        }
        result = self.run_json(
            f"""
$data = {powershell_json(data)}
$values = @($data.valid | ForEach-Object {{
    Get-MihomoTopLevelScalar -Yaml $_.yaml -Name $_.name
}})
$errors = @($data.invalid | ForEach-Object {{
    try {{
        $null = Get-MihomoTopLevelScalar -Yaml $_.yaml -Name $_.name
        [pscustomobject]@{{ rejected = $false; message = "" }}
    }} catch {{
        [pscustomobject]@{{
            rejected = $true
            message = $_.Exception.Message
        }}
    }}
}})
[pscustomobject]@{{ values = $values; errors = $errors }} |
    ConvertTo-Json -Compress
"""
        )

        self.assertEqual([expected for _, _, expected in valid], result["values"])
        self.assertEqual(len(invalid), len(result["errors"]))
        for error in result["errors"]:
            self.assertTrue(error["rejected"], error)
            self.assertIn("secret", error["message"].lower())

    def test_command_line_parser_supports_both_forms_and_rejects_ambiguity(self):
        data = {
            "valid": [
                {
                    "command": (
                        r'ninja-mihomo.exe -d C:\tmp '
                        r'-f "C:\with space\run.yaml"'
                    ),
                    "expected": r"C:\with space\run.yaml",
                },
                {
                    "command": r"ninja-mihomo.exe -f C:\runtime\run.yaml",
                    "expected": r"C:\runtime\run.yaml",
                },
            ],
            "invalid": [
                "ninja-mihomo.exe -f",
                "ninja-mihomo.exe -f one.yaml -f two.yaml",
            ],
        }
        result = self.run_json(
            f"""
$data = {powershell_json(data)}
$paths = @($data.valid | ForEach-Object {{
    Get-MihomoConfigPathFromCommandLine -CommandLine $_.command
}})
$rejected = @($data.invalid | ForEach-Object {{
    try {{
        $null = Get-MihomoConfigPathFromCommandLine -CommandLine $_
        $false
    }} catch {{ $true }}
}})
[pscustomobject]@{{ paths = $paths; rejected = $rejected }} |
    ConvertTo-Json -Compress
"""
        )

        self.assertEqual(
            [case["expected"] for case in data["valid"]], result["paths"]
        )
        self.assertEqual([True, True], result["rejected"])

    def test_candidate_resolution_requires_exactly_one_valid_runtime(self):
        data = {
            "unique": [
                {"Name": "ninja-mihomo.exe",
                 "CommandLine": "ninja-mihomo.exe -f stale.yaml"},
                {"Name": "ninja-mihomo.exe",
                 "CommandLine": 'ninja-mihomo.exe -f "valid config.yaml"'},
            ],
            "none": [
                {"Name": "ninja-mihomo.exe",
                 "CommandLine": "ninja-mihomo.exe -f missing.yaml"},
            ],
            "many": [
                {"Name": "ninja-mihomo.exe",
                 "CommandLine": "ninja-mihomo.exe -f one.yaml"},
                {"Name": "ninja-mihomo.exe",
                 "CommandLine": "ninja-mihomo.exe -f two.yaml"},
            ],
            "configs": {
                "stale.yaml": "external-controller: stale:9090",
                "missing.yaml": "secret: only-one-field",
                "valid config.yaml": (
                    "external-controller: '127.0.0.1:9090'\n"
                    'secret: "synthetic\\u002dsecret"'
                ),
                "one.yaml": "external-controller: one:1\nsecret: one",
                "two.yaml": "external-controller: two:2\nsecret: two",
            },
        }
        result = self.run_json(
            f"""
$data = {powershell_json(data)}
$configs = @{{}}
$data.configs.psobject.Properties | ForEach-Object {{
    $configs[$_.Name] = $_.Value
}}
$reader = {{ param($Path) $configs[$Path] }}
$unique = Resolve-MihomoRuntimeConfig `
    -Processes $data.unique -ReadConfig $reader
$messages = @(foreach ($set in @($data.none, $data.many)) {{
    try {{
        $null = Resolve-MihomoRuntimeConfig `
            -Processes $set -ReadConfig $reader
        "accepted"
    }} catch {{ $_.Exception.Message }}
}})
[pscustomobject]@{{
    path = $unique.ConfigPath
    controller = $unique.ControllerUrl
    secret = $unique.Secret
    messages = $messages
}} | ConvertTo-Json -Compress
"""
        )

        self.assertEqual("valid config.yaml", result["path"])
        self.assertEqual("http://127.0.0.1:9090", result["controller"])
        self.assertEqual("synthetic-secret", result["secret"])
        self.assertIn("No valid", result["messages"][0])
        self.assertIn("Multiple valid", result["messages"][1])

    def test_candidate_resolution_falls_back_to_process_data_directory(self):
        data = {
            "processes": [{
                "Name": "ninja-mihomo.exe",
                "CommandLine": (
                    'ninja-mihomo.exe -d "runtime data" '
                    '-f "deleted temp.yaml"'
                ),
            }],
            "configs": {
                "runtime data\\config.yaml": (
                    "external-controller: 127.0.0.1:9090\n"
                    "secret: synthetic-secret"
                )
            },
        }
        result = self.run_json(
            f"""
$data = {powershell_json(data)}
$configs = @{{}}
$data.configs.psobject.Properties | ForEach-Object {{
    $configs[$_.Name] = $_.Value
}}
$runtime = Resolve-MihomoRuntimeConfig `
    -Processes $data.processes `
    -ReadConfig {{ param($Path) $configs[$Path] }}
[pscustomobject]@{{
    path = $runtime.ConfigPath
    controller = $runtime.ControllerUrl
}} | ConvertTo-Json -Compress
"""
        )

        self.assertEqual("runtime data\\config.yaml", result["path"])
        self.assertEqual("http://127.0.0.1:9090", result["controller"])
    def test_python_override_executes_without_starting_bridge(self):
        result = self.run_json(
            """
$expected = (Get-Command powershell.exe).Source
$env:CHANGYI_PYTHON = $expected
[pscustomobject]@{
    expected = $expected
    actual = Resolve-BridgePythonPath
} | ConvertTo-Json -Compress
"""
        )
        self.assertEqual(result["expected"].lower(), result["actual"].lower())

    def test_concurrency_defaults_to_adaptive_triple_channel(self):
        result = self.run_runtime_json(
            """
Remove-Item Env:CHANGYI_BRIDGE_MAX_WORKERS -ErrorAction SilentlyContinue
Remove-Item Env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY -ErrorAction SilentlyContinue
Set-BridgeConcurrencyEnvironment
[pscustomobject]@{
    workers = $env:CHANGYI_BRIDGE_MAX_WORKERS
    adaptive = $env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY
} | ConvertTo-Json -Compress
"""
        )
        self.assertEqual({"workers": "3", "adaptive": "true"}, result)

    def test_concurrency_preserves_explicit_dual_channel_rollback(self):
        result = self.run_runtime_json(
            """
$env:CHANGYI_BRIDGE_MAX_WORKERS = "2"
$env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "false"
Set-BridgeConcurrencyEnvironment
[pscustomobject]@{
    workers = $env:CHANGYI_BRIDGE_MAX_WORKERS
    adaptive = $env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY
} | ConvertTo-Json -Compress
"""
        )
        self.assertEqual({"workers": "2", "adaptive": "false"}, result)

    def test_concurrency_rejects_invalid_worker_count_fail_closed(self):
        returncode, stdout, stderr = self.run_runtime_powershell(
            """
$env:CHANGYI_BRIDGE_MAX_WORKERS = "4"
$env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "true"
Set-BridgeConcurrencyEnvironment
"""
        )
        self.assertNotEqual(0, returncode, stdout)
        self.assertIn("CHANGYI_BRIDGE_MAX_WORKERS", stderr)

    def test_named_mutex_blocks_an_independent_powershell_process(self):
        name = f"Global\\ChangyiImageBridgeTest-{uuid.uuid4()}"
        holder_script = (
            "$ErrorActionPreference = 'Stop'\n"
            "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n"
            f"{self.functions}\n"
            f"$lock = Enter-BridgeMutex -Name '{name}'\n"
            "try {\n"
            "    [Console]::Out.WriteLine('READY')\n"
            "    [Console]::Out.Flush()\n"
            "    Start-Sleep -Seconds 30\n"
            "} finally { Exit-BridgeMutex -Mutex $lock }\n"
        )
        holder = subprocess.Popen(
            [
                "powershell.exe", "-NoProfile", "-NonInteractive",
                "-EncodedCommand", encode_powershell(holder_script),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        )
        try:
            self.assertEqual("READY", holder.stdout.readline().strip())
            returncode, stdout, stderr = self.run_powershell(
                f"$lock = Enter-BridgeMutex -Name '{name}'"
            )
            self.assertNotEqual(0, returncode, stdout)
            self.assertIn("already running", stderr.lower())
        finally:
            if holder.poll() is None:
                holder.kill()
            holder.communicate(timeout=10)

    def test_environment_scope_is_visible_to_child_and_restores_present_or_absent_values(self):
        python = powershell_json(sys.executable)
        child_code = powershell_json(
            """
import os
import sys

expected = {
    'MIHOMO_CONTROLLER_URL': 'http://synthetic-controller:9090',
    'MIHOMO_CONTROLLER_SECRET': 'synthetic-child-secret',
    'CHANGYI_IMAGE_ROUTE_FAILOVER': 'true',
    'CHANGYI_BRIDGE_MAX_WORKERS': '3',
    'CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS': sys.argv[1],
    'CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY': 'true',
    'CLI_PROXY_IMAGE_MODEL': 'gpt-image-2',
}
sys.exit(0 if all(os.environ.get(key) == value for key, value in expected.items()) else 19)
""".strip()
        )
        result = self.run_json(
            f"""
$names = @(
    "MIHOMO_CONTROLLER_URL",
    "MIHOMO_CONTROLLER_SECRET",
    "CHANGYI_IMAGE_ROUTE_FAILOVER",
    "CHANGYI_BRIDGE_MAX_WORKERS",
    "CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS",
    "CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY",
    "CLI_PROXY_IMAGE_MODEL"
)
$python = [string]({python})
$childCode = [string]({child_code})

$presentValues = @{{}}
foreach ($name in $names) {{
    $presentValues[$name] = switch ($name) {{
        "CHANGYI_BRIDGE_MAX_WORKERS" {{ "3" }}
        "CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY" {{ "true" }}
        default {{ "original-$name" }}
    }}
    Set-Item -LiteralPath "Env:$name" -Value $presentValues[$name]
}}
Invoke-BridgeEnvironmentScope `
    -ControllerUrl "http://synthetic-controller:9090" `
    -Secret "synthetic-child-secret" `
    -Operation {{
        & $python "-c" $childCode $presentValues[
            "CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS"
        ]
        if ($LASTEXITCODE -ne 0) {{
            throw "Child did not inherit scoped bridge environment."
        }}
    }}
$presentRestored = @(
    $names | ForEach-Object {{
        (Get-Item -LiteralPath "Env:$_").Value -ceq $presentValues[$_]
    }}
) -notcontains $false

foreach ($name in $names) {{
    Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
}}
Invoke-BridgeEnvironmentScope `
    -ControllerUrl "http://synthetic-controller:9090" `
    -Secret "synthetic-child-secret" `
    -Operation {{
        & $python "-c" $childCode "1800"
        if ($LASTEXITCODE -ne 0) {{
            throw "Child did not inherit scoped bridge environment."
        }}
    }}
$absentRestored = @(
    $names | ForEach-Object {{
        -not (Test-Path -LiteralPath "Env:$_")
    }}
) -notcontains $false

[pscustomobject]@{{
    childSawScopedValues = $true
    presentRestored = $presentRestored
    absentRestored = $absentRestored
}} | ConvertTo-Json -Compress
"""
        )

        self.assertEqual(
            {
                "childSawScopedValues": True,
                "presentRestored": True,
                "absentRestored": True,
            },
            result,
        )

    def test_environment_exception_restores_values_and_restore_failure_releases_mutex(self):
        mutex_name = f"Global\\ChangyiImageBridgeTest-{uuid.uuid4()}"
        result = self.run_json(
            f"""
$env:MIHOMO_CONTROLLER_URL = "original-controller"
Remove-Item -LiteralPath "Env:MIHOMO_CONTROLLER_SECRET" `
    -ErrorAction SilentlyContinue
$operationMessage = ""
try {{
    Invoke-BridgeEnvironmentScope `
        -ControllerUrl "http://synthetic-controller:9090" `
        -Secret "synthetic-child-secret" `
        -Operation {{ throw "synthetic operation failure" }}
}} catch {{
    $operationMessage = $_.Exception.Message
}}
$operationRestored = (
    $env:MIHOMO_CONTROLLER_URL -ceq "original-controller" -and
    -not (Test-Path -LiteralPath "Env:MIHOMO_CONTROLLER_SECRET")
)

function Restore-BridgeEnvironment {{
    throw "synthetic restore failure"
}}
$restoreMessage = ""
try {{
    Invoke-BridgeMutexScope -Name "{mutex_name}" -Operation {{
        Invoke-BridgeEnvironmentScope `
            -ControllerUrl "http://synthetic-controller:9090" `
            -Secret "synthetic-child-secret" `
            -Operation {{ }}
    }}
}} catch {{
    $restoreMessage = $_.Exception.Message
}}
$reacquired = $null
try {{
    $reacquired = Enter-BridgeMutex -Name "{mutex_name}"
    $mutexReleased = $true
}} catch {{
    $mutexReleased = $false
}} finally {{
    if ($null -ne $reacquired) {{
        Exit-BridgeMutex -Mutex $reacquired
    }}
}}

[pscustomobject]@{{
    operationMessage = $operationMessage
    operationRestored = $operationRestored
    restoreMessage = $restoreMessage
    mutexReleased = $mutexReleased
}} | ConvertTo-Json -Compress
"""
        )

        self.assertIn("synthetic operation failure", result["operationMessage"])
        self.assertTrue(result["operationRestored"])
        self.assertIn("synthetic restore failure", result["restoreMessage"])
        self.assertTrue(result["mutexReleased"])

    def test_source_contracts_preserve_security_portability_and_launch(self):
        self.assertIn(ENTRYPOINT_MARKER, self.source)
        entrypoint = self.source.split(ENTRYPOINT_MARKER, 1)[1]
        for token in (
            "$PSScriptRoot",
            "$env:CHANGYI_PYTHON",
            "$env:LOCALAPPDATA",
            "Get-Command",
            "Get-CimInstance Win32_Process",
            "Resolve-MihomoRuntimeConfig",
            "Get-Content -Raw -LiteralPath",
            "MIHOMO_CONTROLLER_URL",
            "MIHOMO_CONTROLLER_SECRET",
            "CHANGYI_IMAGE_ROUTE_FAILOVER",
        ):
            self.assertIn(token, self.source)
        self.assertNotRegex(self.source, r"(?i)C:\\Users\\")
        self.assertNotIn("Select-Object -First 1", self.source)
        self.assertNotRegex(
            self.source, r"(?im)^\s*(Set-Content|Out-File|Add-Content)\b"
        )
        self.assertNotRegex(
            self.source,
            r"""(?im)^\s*\$env:MIHOMO_CONTROLLER_SECRET\s*=\s*["']""",
        )
        for line in self.source.splitlines():
            if re.search(r"(?i)\bWrite-(Host|Output)\b", line):
                self.assertNotRegex(
                    line,
                    r"(?i)(MIHOMO_CONTROLLER_SECRET|\$[A-Za-z0-9_]*secret)",
                )

        environment_scope = self.functions.index(
            "function Invoke-BridgeEnvironmentScope"
        )
        snapshot = self.functions.index(
            "$environmentSnapshot = @(Save-BridgeEnvironment)",
            environment_scope,
        )
        environment_try = self.functions.index("try", snapshot)
        operation = self.functions.index("& $Operation", environment_try)
        environment_finally = self.functions.index("finally", operation)
        restore = self.functions.index(
            "Restore-BridgeEnvironment", environment_finally
        )
        self.assertTrue(
            environment_scope
            < snapshot
            < environment_try
            < operation
            < environment_finally
            < restore
        )

        mutex_scope = self.functions.index("function Invoke-BridgeMutexScope")
        acquire = self.functions.index(
            "$bridgeMutex = Enter-BridgeMutex", mutex_scope
        )
        mutex_try = self.functions.index("try", acquire)
        locked_operation = self.functions.index("& $Operation", mutex_try)
        mutex_finally = self.functions.index("finally", locked_operation)
        release = self.functions.index("Exit-BridgeMutex", mutex_finally)
        self.assertTrue(
            mutex_scope
            < acquire
            < mutex_try
            < locked_operation
            < mutex_finally
            < release
        )

        locked_entrypoint = entrypoint.index("Invoke-BridgeMutexScope")
        scoped_environment = entrypoint.index(
            "Invoke-BridgeEnvironmentScope", locked_entrypoint
        )
        runner = entrypoint.index(
            "& $python -u -m bridge.runner", scoped_environment
        )
        self.assertTrue(locked_entrypoint < scoped_environment < runner)
        for setting in (
            '$env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS = "1800"',
            '$env:CLI_PROXY_IMAGE_MODEL = "gpt-image-2"',
        ):
            self.assertIn(setting, self.source)
        self.assertIn("Set-BridgeConcurrencyEnvironment", self.source)

    def test_resilient_startup_inherits_valid_concurrency_configuration(self):
        self.assertIn("bridge-runtime-config.ps1", self.resilient_source)
        self.assertIn("Set-BridgeConcurrencyEnvironment", self.resilient_source)
        self.assertNotIn(
            '$env:CHANGYI_BRIDGE_MAX_WORKERS = "3"', self.resilient_source
        )
        self.assertNotIn(
            '$env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "true"',
            self.resilient_source,
        )

    def test_batch_delegates_once_to_powershell(self):
        lines = [line.strip() for line in self.batch.splitlines() if line.strip()]
        self.assertEqual(
            [
                "@echo off",
                (
                    'powershell.exe -NoProfile -ExecutionPolicy Bypass '
                    '-File "%~dp0..\\scripts\\start-image-bridge.ps1"'
                ),
            ],
            lines,
        )
        self.assertEqual(1, self.batch.lower().count("start-image-bridge.ps1"))
        self.assertNotIn("python -u -m bridge.runner", self.batch.lower())


if __name__ == "__main__":
    unittest.main()
