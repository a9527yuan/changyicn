# One Image Per Minute Throughput Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the production GPT Image 2 bridge at two workers and automatically recover from broken Clash AI routes so a healthy batch can average at least one completed image per minute.

**Architecture:** Add a small Mihomo controller client, a thread-safe route failover state machine, and an in-memory throughput tracker. The existing runner owns these components and invokes them around each image step; the startup script discovers the local Mihomo controller configuration without persisting its secret.

**Tech Stack:** Python 3.12 standard library, PowerShell, unittest, existing CLIPROXY/OpenAI-compatible image API, Mihomo REST controller.

---

### Task 1: Mihomo controller client

**Files:**
- Create: `bridge/proxy_route.py`
- Create: `bridge/tests/test_proxy_route.py`

- [ ] **Step 1: Write failing controller tests**

Create tests with a fake HTTP transport:

```python
import json
import unittest
from urllib.parse import unquote

from bridge.proxy_route import MihomoController, RouteSnapshot


class FakeTransport:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, method, url, headers, body, timeout):
        self.calls.append((method, url, headers, body, timeout))
        return self.responses.pop(0)


class MihomoControllerTests(unittest.TestCase):
    def test_discovers_ai_selector_without_exposing_secret(self):
        payload = {
            "proxies": {
                "💬 Ai平台": {
                    "type": "Selector",
                    "now": "新加坡 02",
                    "all": ["新加坡 02", "香港 04", "美国 03"],
                },
                "新加坡 02": {"type": "Unknown", "history": [{"delay": 52}]},
                "香港 04": {"type": "Unknown", "history": [{"delay": 17}]},
                "美国 03": {"type": "Unknown", "history": [{"delay": 140}]},
            }
        }
        transport = FakeTransport([(200, json.dumps(payload).encode("utf-8"))])
        controller = MihomoController(
            "http://127.0.0.1:9097", "controller-secret", transport=transport
        )

        snapshot = controller.snapshot()

        self.assertEqual(
            snapshot,
            RouteSnapshot(
                group="💬 Ai平台",
                current="新加坡 02",
                candidates=("新加坡 02", "香港 04", "美国 03"),
            ),
        )
        self.assertEqual(
            transport.calls[0][2]["Authorization"], "Bearer controller-secret"
        )
        self.assertNotIn("controller-secret", repr(snapshot))

    def test_measures_and_switches_url_encoded_node(self):
        transport = FakeTransport(
            [
                (200, b'{"delay":18}'),
                (204, b""),
            ]
        )
        controller = MihomoController(
            "http://127.0.0.1:9097", "secret", transport=transport
        )

        self.assertEqual(controller.delay("香港 04"), 18)
        controller.select("💬 Ai平台", "香港 04")

        self.assertIn("/delay?", transport.calls[0][1])
        self.assertEqual(
            json.loads(transport.calls[1][3].decode("utf-8")),
            {"name": "香港 04"},
        )
        self.assertIn("Ai", unquote(transport.calls[1][1]))
```

- [ ] **Step 2: Run the tests and verify RED**

Run:

```powershell
python -m unittest bridge.tests.test_proxy_route.MihomoControllerTests -v
```

Expected: FAIL with `ModuleNotFoundError: No module named 'bridge.proxy_route'`.

- [ ] **Step 3: Implement the controller boundary**

Create `bridge/proxy_route.py` with:

```python
from __future__ import annotations

from dataclasses import dataclass
import json
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


CHATGPT_DELAY_URL = "https://chatgpt.com/backend-api/codex/images/generations"


@dataclass(frozen=True)
class RouteSnapshot:
    group: str
    current: str
    candidates: tuple[str, ...]


def _urllib_transport(method, url, headers, body, timeout):
    request = Request(url, data=body, headers=headers, method=method)
    with urlopen(request, timeout=timeout) as response:
        return response.status, response.read()


class MihomoController:
    def __init__(self, base_url, secret, *, timeout=10, transport=None):
        self.base_url = base_url.rstrip("/")
        self._secret = secret
        self.timeout = timeout
        self._transport = transport or _urllib_transport

    def _request(self, method, path, body=None):
        headers = {"Authorization": f"Bearer {self._secret}"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        status, raw = self._transport(
            method,
            f"{self.base_url}{path}",
            headers,
            body,
            self.timeout,
        )
        if status not in (200, 204):
            raise RuntimeError(f"Mihomo controller HTTP {status}")
        return json.loads(raw.decode("utf-8")) if raw else None

    def snapshot(self):
        proxies = self._request("GET", "/proxies")["proxies"]
        matches = [
            (name, value)
            for name, value in proxies.items()
            if value.get("type") == "Selector"
            and "ai" in name.casefold().replace(" ", "")
        ]
        if len(matches) != 1:
            raise RuntimeError("Mihomo AI selector was not uniquely identified")
        name, value = matches[0]
        candidates = tuple(
            candidate
            for candidate in value.get("all", [])
            if candidate in proxies
            and proxies[candidate].get("type")
            not in {"Selector", "URLTest", "Fallback", "LoadBalance"}
        )
        return RouteSnapshot(name, value["now"], candidates)

    def delay(self, node):
        query = urlencode({"timeout": 10000, "url": CHATGPT_DELAY_URL})
        payload = self._request(
            "GET", f"/proxies/{quote(node, safe='')}/delay?{query}"
        )
        return int(payload["delay"])

    def select(self, group, node):
        body = json.dumps(
            {"name": node}, ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")
        self._request(
            "PUT", f"/proxies/{quote(group, safe='')}", body
        )
```

The module must never expose `_secret` through `repr`, logging, exceptions, or snapshots.

- [ ] **Step 4: Run controller tests and verify GREEN**

Run the Step 2 command.

Expected: both tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add bridge/proxy_route.py bridge/tests/test_proxy_route.py
git commit -m "feat: control the local AI proxy route"
```

### Task 2: Route failure classification and bounded failover

**Files:**
- Modify: `bridge/proxy_route.py`
- Modify: `bridge/tests/test_proxy_route.py`

- [ ] **Step 1: Add failing state-machine tests**

Append:

```python
from bridge.proxy_route import ImageRouteFailover, is_route_failure


class StatusError(RuntimeError):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class FakeController:
    def __init__(self):
        self.selected = []
        self.snapshot_value = RouteSnapshot(
            "💬 Ai平台",
            "新加坡 02",
            ("新加坡 02", "香港 04", "美国 03"),
        )
        self.delays = {"香港 04": 17, "美国 03": 140}

    def snapshot(self):
        return self.snapshot_value

    def delay(self, node):
        return self.delays[node]

    def select(self, group, node):
        self.selected.append((group, node))


class ImageRouteFailoverTests(unittest.TestCase):
    def test_two_eof_failures_switch_to_first_real_probe_success(self):
        controller = FakeController()
        probes = {"香港 04": False, "美国 03": True}
        manager = ImageRouteFailover(
            controller,
            lambda node: probes[node],
            now=lambda: 1000,
        )

        self.assertFalse(manager.record_failure(RuntimeError("unexpected EOF")))
        self.assertTrue(manager.record_failure(RuntimeError("unexpected EOF")))

        self.assertEqual(
            controller.selected,
            [
                ("💬 Ai平台", "香港 04"),
                ("💬 Ai平台", "美国 03"),
            ],
        )
        self.assertEqual(manager.current_node, "美国 03")

    def test_auth_rate_limit_and_bad_input_never_switch(self):
        controller = FakeController()
        manager = ImageRouteFailover(controller, lambda node: True, now=lambda: 1)
        for error in (
            StatusError(401, "unauthorized"),
            StatusError(403, "forbidden"),
            StatusError(429, "rate limited"),
            StatusError(400, "invalid image"),
        ):
            manager.record_failure(error)
            manager.record_failure(error)
        self.assertEqual(controller.selected, [])

    def test_all_failed_candidates_restore_original_and_cool_down(self):
        controller = FakeController()
        now = [1000]
        manager = ImageRouteFailover(
            controller,
            lambda node: False,
            now=lambda: now[0],
        )
        manager.record_failure(RuntimeError("unexpected EOF"))
        self.assertFalse(manager.record_failure(RuntimeError("unexpected EOF")))
        self.assertEqual(controller.selected[-1], ("💬 Ai平台", "新加坡 02"))
        self.assertTrue(manager.blocked)

        controller.selected.clear()
        now[0] += 60
        manager.record_failure(RuntimeError("unexpected EOF"))
        manager.record_failure(RuntimeError("unexpected EOF"))
        self.assertEqual(controller.selected, [])
```

- [ ] **Step 2: Run tests and verify RED**

Run:

```powershell
python -m unittest bridge.tests.test_proxy_route.ImageRouteFailoverTests -v
```

Expected: FAIL because `ImageRouteFailover` and `is_route_failure` do not exist.

- [ ] **Step 3: Implement the failover state machine**

Add:

```python
from collections import deque
import threading
import time

from bridge.concurrency import failure_details


ROUTE_STATUSES = {502, 503, 504}


def is_route_failure(error):
    status, kind = failure_details(error)
    message = str(error).casefold()
    if status in ROUTE_STATUSES:
        return True
    if status in {400, 401, 403, 429}:
        return False
    return kind == "upstream" and any(
        marker in message
        for marker in (
            "unexpected eof",
            "timed out",
            "timeout",
            "remote end closed",
            "connection reset",
        )
    )


class ImageRouteFailover:
    def __init__(
        self,
        controller,
        probe,
        *,
        now=None,
        failure_window=300,
        cooldown=1800,
        max_candidates=3,
    ):
        self.controller = controller
        self.probe = probe
        self.now = now or time.time
        self.failure_window = failure_window
        self.cooldown = cooldown
        self.max_candidates = max_candidates
        self.current_node = None
        self.blocked = False
        self._failures = deque()
        self._cooldowns = {}
        self._lock = threading.Lock()

    def record_failure(self, error):
        if not is_route_failure(error):
            return False
        with self._lock:
            now = self.now()
            cutoff = now - self.failure_window
            while self._failures and self._failures[0] < cutoff:
                self._failures.popleft()
            self._failures.append(now)
            if len(self._failures) < 2:
                return False
            self._failures.clear()
            return self._recover(now)

    def _recover(self, now):
        snapshot = self.controller.snapshot()
        self.current_node = snapshot.current
        candidates = [
            node
            for node in snapshot.candidates
            if node != snapshot.current
            and self._cooldowns.get(node, 0) <= now
        ]
        measured = []
        for node in candidates:
            try:
                measured.append((self.controller.delay(node), node))
            except Exception:
                self._cooldowns[node] = now + self.cooldown
        attempted = 0
        for _, node in sorted(measured):
            if attempted >= self.max_candidates:
                break
            attempted += 1
            self.controller.select(snapshot.group, node)
            try:
                if self.probe(node):
                    self.current_node = node
                    self.blocked = False
                    return True
            except Exception:
                pass
            self._cooldowns[node] = now + self.cooldown
        if attempted:
            self.controller.select(snapshot.group, snapshot.current)
            self._cooldowns[snapshot.current] = now + self.cooldown
        self.blocked = True
        return False
```

Ensure a concurrent second caller blocks on the same lock and cannot launch a duplicate recovery pass.

- [ ] **Step 4: Run all proxy-route tests**

Run:

```powershell
python -m unittest bridge.tests.test_proxy_route -v
```

Expected: all tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add bridge/proxy_route.py bridge/tests/test_proxy_route.py
git commit -m "feat: fail over broken image routes"
```

### Task 3: In-memory throughput tracking

**Files:**
- Create: `bridge/throughput.py`
- Create: `bridge/tests/test_throughput.py`
- Modify: `bridge/client.py`
- Modify: `bridge/tests/test_bridge.py`

- [ ] **Step 1: Write failing tracker tests**

```python
import unittest
from bridge.throughput import ThroughputTracker


class ThroughputTrackerTests(unittest.TestCase):
    def test_rolling_ten_successes_compute_completion_interval(self):
        tracker = ThroughputTracker(limit=10)
        for index in range(11):
            tracker.record_success(
                f"step-{index}",
                node="香港 04",
                started_at=index * 55 - 20,
                completed_at=index * 55,
            )
        snapshot = tracker.snapshot()
        self.assertEqual(snapshot["sampleSize"], 10)
        self.assertEqual(snapshot["averageCompletionIntervalSeconds"], 55)
        self.assertTrue(snapshot["targetMet"])
        self.assertEqual(snapshot["node"], "香港 04")

    def test_less_than_ten_successes_do_not_claim_target(self):
        tracker = ThroughputTracker(limit=10)
        tracker.record_success(
            "step-1", node="香港 04", started_at=0, completed_at=50
        )
        self.assertFalse(tracker.snapshot()["targetMeasured"])

    def test_api_call_event_keeps_timing_but_not_sensitive_input(self):
        tracker = ThroughputTracker(limit=10)
        tracker.record_api_call(
            {
                "endpoint": "images/edits",
                "startedAt": 10,
                "completedAt": 42,
                "succeeded": True,
                "node": "香港 04",
            }
        )
        snapshot = tracker.snapshot()
        self.assertEqual(snapshot["lastApiDurationSeconds"], 32)
        self.assertNotIn("prompt", snapshot)
        self.assertNotIn("apiKey", snapshot)
```

Add `BridgeClient` tests that inject an observer into `generate()` and `edit_images()`. Assert the observer always runs on success and failure and receives only endpoint, start time, completion time, and success state.

- [ ] **Step 2: Run tests and verify RED**

Run:

```powershell
python -m unittest bridge.tests.test_throughput bridge.tests.test_bridge -v
```

Expected: FAIL with `ModuleNotFoundError`.

- [ ] **Step 3: Implement the tracker**

```python
from collections import deque
import threading


class ThroughputTracker:
    def __init__(self, limit=10, target_seconds=60):
        self.limit = limit
        self.target_seconds = target_seconds
        self._successes = deque(maxlen=limit)
        self._api_calls = deque(maxlen=50)
        self._lock = threading.Lock()

    def record_api_call(self, event):
        safe = {
            key: event.get(key)
            for key in (
                "endpoint",
                "startedAt",
                "completedAt",
                "succeeded",
                "node",
            )
        }
        safe["durationSeconds"] = max(
            0, safe["completedAt"] - safe["startedAt"]
        )
        with self._lock:
            self._api_calls.append(safe)
        return self.snapshot()

    def record_success(self, step_id, *, node, started_at, completed_at):
        with self._lock:
            self._successes.append(
                {
                    "stepId": step_id,
                    "node": node,
                    "startedAt": started_at,
                    "completedAt": completed_at,
                    "durationSeconds": max(0, completed_at - started_at),
                }
            )
        return self.snapshot()

    def snapshot(self):
        with self._lock:
            values = list(self._successes)
            api_calls = list(self._api_calls)
        interval = None
        if len(values) >= 2:
            interval = (
                values[-1]["completedAt"] - values[0]["completedAt"]
            ) / (len(values) - 1)
        measured = len(values) == self.limit
        return {
            "sampleSize": len(values),
            "targetMeasured": measured,
            "averageCompletionIntervalSeconds": interval,
            "targetMet": measured
            and interval is not None
            and interval <= self.target_seconds,
            "node": values[-1]["node"] if values else None,
            "lastApiDurationSeconds": (
                api_calls[-1]["durationSeconds"] if api_calls else None
            ),
        }
```

Add a repr-hidden observer field at the end of the existing `BridgeClient` dataclass:

```python
image_observer: Callable[[dict], None] | None = field(
    default=None, repr=False
)
```

Add a helper:

```python
def _observed_image_call(self, endpoint, action):
    started = time.monotonic()
    succeeded = False
    try:
        result = action()
        succeeded = True
        return result
    finally:
        if self.image_observer is not None:
            self.image_observer(
                {
                    "endpoint": endpoint,
                    "startedAt": started,
                    "completedAt": time.monotonic(),
                    "succeeded": succeeded,
                }
            )
```

Route the existing body of `generate()` through `_observed_image_call("images/generations", action)` and the existing body of `edit_images()` through `_observed_image_call("images/edits", action)`. Never put prompts, images, keys, headers, URLs, or OAuth values in the event.

Avoid calling `snapshot()` while holding a non-reentrant lock; copy both deques under the lock and calculate outside it.

- [ ] **Step 4: Run tracker tests and verify GREEN**

Run the Step 2 command.

Expected: both tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add bridge/throughput.py bridge/tests/test_throughput.py bridge/client.py bridge/tests/test_bridge.py
git commit -m "feat: track image completion throughput"
```

### Task 4: Integrate failover and metrics into the runner

**Files:**
- Modify: `bridge/runner.py`
- Modify: `bridge/tests/test_task6_quality.py`
- Modify: `bridge/tests/test_runner_image_routing.py`

- [ ] **Step 1: Write failing runner integration tests**

Add tests that inject a fake route manager and tracker:

```python
class FakeRouteManager:
    current_node = "香港 04"
    blocked = False

    def __init__(self):
        self.failures = []

    def record_failure(self, error):
        self.failures.append(str(error))
        return True


class FakeTracker:
    def __init__(self):
        self.successes = []
        self.api_calls = []

    def record_api_call(self, event):
        self.api_calls.append(event)
        return {}

    def record_success(self, step_id, **values):
        self.successes.append((step_id, values))
        return {
            "sampleSize": 1,
            "targetMeasured": False,
            "targetMet": False,
        }


def test_runner_reports_image_success_to_tracker(self):
    route = FakeRouteManager()
    tracker = FakeTracker()
    run(
        client=self.client,
        worker_factory=lambda: self.client,
        controller=self.controller,
        scheduler_factory=self.scheduler_factory,
        route_manager=route,
        throughput_tracker=tracker,
        monotonic=self.clock,
        sleep=self.stop_after_one_tick,
        model="gpt-image-2",
    )
    self.assertEqual(tracker.successes[0][0], "step-1")
    self.assertEqual(
        tracker.successes[0][1]["node"], "香港 04"
    )


def test_runner_sends_worker_failure_to_route_manager(self):
    route = FakeRouteManager()
    # Configure the fake worker process to raise RuntimeError("unexpected EOF").
    # Run one scheduler outcome drain.
    self.assertEqual(route.failures, ["unexpected EOF"])
```

Add an environment test asserting failover is disabled when the required local controller values are absent, rather than crashing ordinary unit tests.

- [ ] **Step 2: Run focused runner tests and verify RED**

Run:

```powershell
python -m unittest bridge.tests.test_task6_quality bridge.tests.test_runner_image_routing -v
```

Expected: FAIL because `run()` does not accept `route_manager` or `throughput_tracker`.

- [ ] **Step 3: Add runner composition**

Update `run()`:

```python
from .proxy_route import MihomoController, ImageRouteFailover
from .throughput import ThroughputTracker


def run(
    *,
    sleep=time.sleep,
    process=process_step,
    client=None,
    worker_factory=None,
    controller=None,
    scheduler_factory=BridgeScheduler,
    model=None,
    monotonic=time.monotonic,
    route_manager=None,
    throughput_tracker=None,
):
    throughput_tracker = throughput_tracker or ThroughputTracker()

    def image_observer(event):
        observed = dict(event)
        observed["node"] = (
            route_manager.current_node
            if route_manager is not None
            else None
        )
        throughput_tracker.record_api_call(observed)

    # Continue with the current client and worker_factory setup.

    failover_enabled = strict_bool_env(
        "CHANGYI_IMAGE_ROUTE_FAILOVER", False
    )
    if route_manager is None and failover_enabled:
        controller_url = required("MIHOMO_CONTROLLER_URL")
        controller_secret = required("MIHOMO_CONTROLLER_SECRET")
        mihomo = MihomoController(controller_url, controller_secret)

        def probe(_node):
            probe_client = client_type(
                worker_url,
                bridge_key,
                api_key,
                local_api=local_api,
                trusted_result_hosts=trusted_hosts,
                local_api_timeout_seconds=min(timeout, 120),
            )
            result = probe_client.generate(
                "A white ceramic cube on a plain white background",
                "gpt-image-2",
                "square",
            )
            return bool(result)

        route_manager = ImageRouteFailover(mihomo, probe)
```

For both existing `worker_factory` branches, construct task clients with:

```python
image_observer=image_observer,
```

The coordinator client and failover probe client do not receive this observer, so heartbeat/model requests and disposable route probes cannot inflate user-task throughput.

Wrap the existing `scheduled_process`:

```python
    def scheduled_process(worker, step, selected_model):
        started_at = monotonic()
        try:
            _process_with_heartbeat(worker, step, selected_model, process)
        except BaseException as exc:
            if route_manager is not None:
                route_manager.record_failure(exc)
            raise
        completed_at = monotonic()
        node = (
            route_manager.current_node
            if route_manager is not None
            else None
        )
        snapshot = throughput_tracker.record_success(
            step["id"],
            node=node,
            started_at=started_at,
            completed_at=completed_at,
        )
        print(
            json.dumps(
                {
                    "event": "image_step_completed",
                    "stepId": step["id"],
                    "durationSeconds": round(
                        completed_at - started_at, 2
                    ),
                    "node": node,
                    "throughput": snapshot,
                },
                ensure_ascii=False,
                separators=(",", ":"),
            )
        )
```

Do not print controller secrets, API keys, task prompts, reference names, or OAuth metadata.

Before each `scheduler.tick()`, stop new claims if all tested routes failed:

```python
            if route_manager is not None and route_manager.blocked:
                scheduler.stop_claiming()
            scheduler.tick()
```

Existing in-flight work may finish; no new work is claimed until the operator restarts after restoring a healthy route.

- [ ] **Step 4: Run focused and full Python tests**

Run:

```powershell
python -m unittest bridge.tests.test_task6_quality bridge.tests.test_runner_image_routing -v
python -m unittest discover -s bridge/tests -p "test*.py"
python -m unittest bridge.test_full_workbench
```

Expected: all tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add bridge/runner.py bridge/tests/test_task6_quality.py bridge/tests/test_runner_image_routing.py
git commit -m "feat: recover image routes from the bridge"
```

### Task 5: Discover Mihomo controller settings at startup

**Files:**
- Modify: `scripts/start-image-bridge.ps1`
- Modify: `bridge/run_bridge.bat`
- Create: `bridge/tests/test_startup_route_config.py`

- [ ] **Step 1: Write failing source-safety tests**

```python
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[2]


class StartupRouteConfigTests(unittest.TestCase):
    def test_powershell_discovers_controller_without_hardcoded_secret(self):
        source = (ROOT / "scripts/start-image-bridge.ps1").read_text(
            encoding="utf-8"
        )
        self.assertIn("MIHOMO_CONTROLLER_URL", source)
        self.assertIn("MIHOMO_CONTROLLER_SECRET", source)
        self.assertIn("CHANGYI_IMAGE_ROUTE_FAILOVER", source)
        self.assertIn("Get-CimInstance Win32_Process", source)
        self.assertNotRegex(
            source,
            r"MIHOMO_CONTROLLER_SECRET\s*=\s*[\"'][^$]",
        )

    def test_batch_entry_delegates_to_one_powershell_startup(self):
        source = (ROOT / "bridge/run_bridge.bat").read_text(
            encoding="utf-8"
        )
        self.assertIn("start-image-bridge.ps1", source)
        self.assertNotIn("python -u -m bridge.runner", source)
```

- [ ] **Step 2: Run tests and verify RED**

Run:

```powershell
python -m unittest bridge.tests.test_startup_route_config -v
```

Expected: FAIL because the startup script does not discover Mihomo settings and the batch file directly starts Python.

- [ ] **Step 3: Add in-memory startup discovery**

Before launching Python, add:

```powershell
$mihomo = Get-CimInstance Win32_Process |
    Where-Object {
        $_.Name -eq "ninja-mihomo.exe" -and
        $_.CommandLine -match "(?:^|\s)-f\s+"
    } |
    Select-Object -First 1

if (-not $mihomo) {
    throw "Running ninja-mihomo.exe was not found"
}

$configMatch = [regex]::Match(
    $mihomo.CommandLine,
    '(?:^|\s)-f\s+(?:"([^"]+)"|(\S+))'
)
if (-not $configMatch.Success) {
    throw "Mihomo runtime config path was not found"
}
$configPath = if ($configMatch.Groups[1].Success) {
    $configMatch.Groups[1].Value
} else {
    $configMatch.Groups[2].Value
}
$config = Get-Content -Raw -LiteralPath $configPath

$controllerMatch = [regex]::Match(
    $config,
    '(?m)^external-controller:\s*["'']?([^"''\r\n]+)'
)
$secretMatch = [regex]::Match(
    $config,
    '(?m)^secret:\s*["'']?([^"''\r\n]+)'
)
if (-not $controllerMatch.Success -or -not $secretMatch.Success) {
    throw "Mihomo controller settings were not found"
}

$controller = $controllerMatch.Groups[1].Value.Trim()
$env:MIHOMO_CONTROLLER_URL = if ($controller -match '^https?://') {
    $controller
} else {
    "http://$controller"
}
$env:MIHOMO_CONTROLLER_SECRET = $secretMatch.Groups[1].Value.Trim()
$env:CHANGYI_IMAGE_ROUTE_FAILOVER = "true"
```

Replace `bridge/run_bridge.bat` with one delegated entry:

```bat
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\scripts\start-image-bridge.ps1"
```

The scripts must not echo the discovered secret.

- [ ] **Step 4: Run startup and Python test suites**

Run:

```powershell
python -m unittest bridge.tests.test_startup_route_config -v
python -m unittest discover -s bridge/tests -p "test*.py"
```

Expected: all tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add scripts/start-image-bridge.ps1 bridge/run_bridge.bat bridge/tests/test_startup_route_config.py
git commit -m "feat: enable image route recovery at startup"
```

### Task 6: Documentation, verification, restart, and live throughput check

**Files:**
- Modify: `docs/operations/adaptive-image-bridge.md`

- [ ] **Step 1: Update operations documentation**

Document:

- GPT Image 2 remains fixed at two workers.
- Automatic switching touches only the Clash AI platform selector.
- Two qualifying network failures within five minutes trigger recovery.
- Each failed node cools down for 30 minutes.
- 401, 403, and 429 do not trigger route changes.
- The rolling ten-success metric is the source of truth for one image per minute.
- If all candidates fail, restore the original node and stop claiming new work.

- [ ] **Step 2: Scan for credentials and unsafe logging**

Run:

```powershell
rg -n "MIHOMO_CONTROLLER_SECRET\s*=\s*['\"][^$]|Bearer [A-Za-z0-9_-]{12,}|CLI_PROXY_API_KEY\s*=\s*['\"]" bridge scripts docs/operations
rg -n "print\(.*secret|print\(.*api_key|print\(.*prompt" bridge
```

Expected: no production credential value and no sensitive logging.

- [ ] **Step 3: Run complete verification**

Run:

```powershell
python -m unittest discover -s bridge/tests -p "test*.py"
python -m unittest bridge.test_full_workbench
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
git diff --check
```

Expected: all Python and TypeScript tests PASS, typecheck exits 0, production build completes, and `git diff --check` reports no errors.

- [ ] **Step 4: Commit the runbook**

```powershell
git add docs/operations/adaptive-image-bridge.md
git commit -m "docs: operate automatic image route recovery"
```

- [ ] **Step 5: Restart exactly one bridge**

Run:

```powershell
Stop-ScheduledTask -TaskName "Changyi-ImageBridge" -TaskPath "\"
Start-ScheduledTask -TaskName "Changyi-ImageBridge" -TaskPath "\"
Get-CimInstance Win32_Process |
  Where-Object {
    $_.Name -eq "python.exe" -and
    $_.CommandLine -match "\-u\s+\-m\s+bridge\.runner"
  } |
  Select-Object ProcessId, ParentProcessId, CommandLine
```

Expected: scheduled task state is `Running` and exactly one runner process exists.

- [ ] **Step 6: Verify the real image route**

Use the existing local API key from the environment without printing it. Submit one minimal GPT Image 2 generation through `http://127.0.0.1:8317/v1/images/generations`.

Expected:

- One candidate route returns HTTP 200 with valid image data.
- The result is retained only in memory.
- The CLIPROXY log no longer shows consecutive `unexpected EOF` for the selected node.

- [ ] **Step 7: Measure the B target on real work**

After the user confirms a batch containing at least 10 executable image steps:

1. Read the ten success log events.
2. Calculate `(last completion - first completion) / 9`.
3. Report the measured interval.

Expected: average completion interval is at most 60 seconds. If it is higher because GPT calls average more than 120 seconds under two workers, report the measured upstream limit and do not increase concurrency without a separate approval.
