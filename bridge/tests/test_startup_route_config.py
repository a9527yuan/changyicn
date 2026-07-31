from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[2]
START_SCRIPT = ROOT / "scripts" / "start-image-bridge.ps1"
RUN_BRIDGE = ROOT / "bridge" / "run_bridge.bat"


class StartupRouteConfigSourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.powershell = START_SCRIPT.read_text(encoding="utf-8")
        cls.batch = RUN_BRIDGE.read_text(encoding="utf-8")

    def test_powershell_discovers_mihomo_runtime_config(self):
        self.assertIn("Get-CimInstance Win32_Process", self.powershell)
        self.assertIn("ninja-mihomo.exe", self.powershell)
        self.assertIn("CommandLine", self.powershell)
        self.assertIn("-f", self.powershell)
        self.assertIn("Get-Content -Raw -LiteralPath", self.powershell)

    def test_powershell_supports_quoted_and_unquoted_config_paths(self):
        self.assertIn('(?<quoted>[^"]+)', self.powershell)
        self.assertIn(r"(?<unquoted>\S+)", self.powershell)

    def test_powershell_reads_route_fields_and_exports_only_environment(self):
        self.assertIn("external-controller", self.powershell)
        self.assertIn("secret", self.powershell)
        self.assertIn("MIHOMO_CONTROLLER_URL", self.powershell)
        self.assertIn("MIHOMO_CONTROLLER_SECRET", self.powershell)
        self.assertIn("CHANGYI_IMAGE_ROUTE_FAILOVER", self.powershell)
        self.assertRegex(
            self.powershell,
            r'(?i)\$[A-Za-z0-9_]+\s*=\s*"http://\$[A-Za-z0-9_]+"',
        )
        self.assertNotRegex(
            self.powershell,
            r"(?im)^\s*(Set-Content|Out-File|Add-Content)\b",
        )

    def test_powershell_has_clear_errors_for_missing_runtime_data(self):
        self.assertRegex(
            self.powershell,
            r'(?is)throw\s+["\'][^"\']*ninja-mihomo[^"\']*["\']',
        )
        self.assertRegex(
            self.powershell,
            r'(?is)throw\s+["\'][^"\']*external-controller[^"\']*["\']',
        )
        self.assertRegex(
            self.powershell,
            r'(?is)throw\s+["\'][^"\']*secret[^"\']*["\']',
        )

    def test_powershell_does_not_hardcode_or_output_secret(self):
        self.assertNotRegex(
            self.powershell,
            r"""(?im)^\s*\$env:MIHOMO_CONTROLLER_SECRET\s*=\s*["']""",
        )
        for line in self.powershell.splitlines():
            if re.search(r"(?i)\bWrite-(Host|Output)\b", line):
                self.assertNotRegex(
                    line,
                    r"(?i)(MIHOMO_CONTROLLER_SECRET|\$[A-Za-z0-9_]*secret)",
                )

    def test_existing_bridge_launch_configuration_is_preserved(self):
        self.assertIn('$env:CHANGYI_BRIDGE_MAX_WORKERS = "2"', self.powershell)
        self.assertIn(
            '$env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS = "1800"',
            self.powershell,
        )
        self.assertIn(
            '$env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "false"',
            self.powershell,
        )
        self.assertIn('$env:CLI_PROXY_IMAGE_MODEL = "gpt-image-2"', self.powershell)
        self.assertIn("& $python -u -m bridge.runner", self.powershell)

    def test_batch_delegates_once_to_powershell(self):
        meaningful_lines = [
            line.strip()
            for line in self.batch.splitlines()
            if line.strip()
        ]
        self.assertEqual(
            [
                "@echo off",
                (
                    'powershell.exe -NoProfile -ExecutionPolicy Bypass '
                    '-File "%~dp0..\\scripts\\start-image-bridge.ps1"'
                ),
            ],
            meaningful_lines,
        )
        self.assertEqual(1, self.batch.lower().count("start-image-bridge.ps1"))
        self.assertNotIn("python -u -m bridge.runner", self.batch.lower())


if __name__ == "__main__":
    unittest.main()
