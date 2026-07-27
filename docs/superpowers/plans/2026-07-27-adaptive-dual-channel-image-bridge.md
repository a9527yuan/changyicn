# Adaptive Dual-Channel Image Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a stable adaptive image bridge that normally processes two images at once, automatically falls back to one channel during upstream trouble, and recovers without duplicating successful work.

**Architecture:** Keep one local bridge process and add a pure adaptive-concurrency state machine plus a two-slot threaded scheduler. Persist retry eligibility and bridge runtime status in D1, keep atomic claim-token semantics in the Worker, and render the global bridge mode plus per-task throughput metrics in the existing results page.

**Tech Stack:** Python 3.12 standard library, Cloudflare Workers/Hono, Cloudflare D1/KV, TypeScript, React, Vitest, Testing Library, PowerShell.

---

## File map

**Create**

- `migrations/0010_adaptive_bridge_runtime.sql` — backward-compatible D1 columns and indexes for delayed retries and bridge runtime state.
- `src/worker/bridge-runtime.ts` — validated Worker-side bridge heartbeat contract.
- `src/worker/bridge-runtime.test.ts` — pure contract tests.
- `src/worker/retry-policy.ts` — transient/auth classification and bounded retry delay calculation.
- `src/worker/retry-policy.test.ts` — pure retry-policy tests.
- `bridge/concurrency.py` — pure adaptive concurrency controller.
- `bridge/scheduler.py` — single-process, two-slot bridge scheduler.
- `bridge/tests/test_adaptive_concurrency.py` — controller state-machine tests.
- `bridge/tests/test_bridge_scheduler.py` — scheduler concurrency, pause, and isolation tests.
- `src/web/workbench/BridgePerformanceStatus.tsx` — compact results-page bridge/ETA presentation.
- `src/web/workbench/BridgePerformanceStatus.test.tsx` — component tests.
- `docs/operations/adaptive-image-bridge.md` — start, diagnose, and single-channel rollback runbook.

**Modify**

- `bridge/client.py` — configurable local image API timeout and enriched heartbeat payload.
- `bridge/runner.py` — compose controller, scheduler, worker clients, heartbeat, and auth recovery.
- `bridge/tests/test_bridge.py` — heartbeat payload and client compatibility tests.
- `bridge/tests/test_task6_quality.py` — replace obsolete global 300-second circuit tests with timeout/error-classification coverage.
- `bridge/tests/test_database_migration.py` — verify migration 0010 defaults and indexes.
- `scripts/start-image-bridge.ps1` — stable defaults without embedding credentials.
- `bridge/run_bridge.bat` — the same defaults for manual Windows startup.
- `src/worker/router.ts` — heartbeat persistence, delayed claim filter, delayed retries, runtime status response, and task timing summaries.
- `src/worker/image-routes.test.ts` — delayed retry, claim eligibility, and callback regression coverage.
- `src/worker/router.test.ts` — authenticated runtime-status response coverage.
- `src/worker/router.tasks.test.ts` — task timing and claimed-name summary coverage.
- `src/web/workbench/service-status.ts` — strict bridge runtime type and validator.
- `src/web/workbench/service-status.test.ts` — new contract validation.
- `src/web/workbench/types.ts` — task timing and claimed-name fields.
- `src/web/lib/workbench-api.ts` — consume the enriched server contracts.
- `src/web/lib/workbench-api.test.ts` — API contract regression tests.
- `src/web/workbench/TaskCenter.tsx` — poll and render bridge performance state.
- `src/web/workbench/TaskCenter.test.tsx` — results-page runtime display and refresh tests.
- `src/web/workbench/workbench.css` — compact mode, reason, countdown, and current-output styles.

## Task 1: Add backward-compatible runtime schema

**Files:**

- Create: `migrations/0010_adaptive_bridge_runtime.sql`
- Modify: `bridge/tests/test_database_migration.py`

- [ ] **Step 1: Write the failing migration test**

Add a second test class to `bridge/tests/test_database_migration.py`:

```python
class AdaptiveRuntimeMigrationTests(unittest.TestCase):
    def test_adds_retry_schedule_and_safe_single_channel_defaults(self):
        db = sqlite3.connect(":memory:")
        db.executescript("""
        CREATE TABLE steps (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          lease_until TEXT
        );
        CREATE TABLE bridge_status (
          singleton INTEGER PRIMARY KEY,
          heartbeat_at TEXT NOT NULL,
          reported_at TEXT NOT NULL,
          models_json TEXT NOT NULL
        );
        INSERT INTO steps VALUES('step-1', 'pending', NULL);
        INSERT INTO bridge_status VALUES(1, '2026-07-27T00:00:00.000Z', '2026-07-27T00:00:00.000Z', '[]');
        """)

        migration = Path(__file__).parents[2] / "migrations" / "0010_adaptive_bridge_runtime.sql"
        db.executescript(migration.read_text(encoding="utf-8"))

        step_columns = {row[1] for row in db.execute("PRAGMA table_info(steps)")}
        bridge_columns = {row[1] for row in db.execute("PRAGMA table_info(bridge_status)")}
        self.assertIn("next_attempt_at", step_columns)
        self.assertEqual(
            {
                "mode", "max_workers", "active_workers", "degraded_until",
                "degrade_reason", "auth_blocked",
            } - bridge_columns,
            set(),
        )
        row = db.execute(
            "SELECT mode,max_workers,active_workers,degraded_until,degrade_reason,auth_blocked "
            "FROM bridge_status WHERE singleton=1"
        ).fetchone()
        self.assertEqual(row, ("single", 1, 0, None, None, 0))
        indexes = {row[1] for row in db.execute("PRAGMA index_list(steps)")}
        self.assertIn("idx_steps_retry_eligibility", indexes)
```

- [ ] **Step 2: Run the test and verify it fails**

Run:

```powershell
python -m unittest bridge.tests.test_database_migration.AdaptiveRuntimeMigrationTests -v
```

Expected: `ERROR` because `migrations/0010_adaptive_bridge_runtime.sql` does not exist.

- [ ] **Step 3: Create the migration**

Create `migrations/0010_adaptive_bridge_runtime.sql`:

```sql
ALTER TABLE steps ADD COLUMN next_attempt_at TEXT;

ALTER TABLE bridge_status ADD COLUMN mode TEXT NOT NULL DEFAULT 'single'
  CHECK (mode IN ('single','dual','single_protection','auth_blocked'));
ALTER TABLE bridge_status ADD COLUMN max_workers INTEGER NOT NULL DEFAULT 1
  CHECK (max_workers IN (1,2));
ALTER TABLE bridge_status ADD COLUMN active_workers INTEGER NOT NULL DEFAULT 0
  CHECK (active_workers BETWEEN 0 AND 2);
ALTER TABLE bridge_status ADD COLUMN degraded_until TEXT;
ALTER TABLE bridge_status ADD COLUMN degrade_reason TEXT;
ALTER TABLE bridge_status ADD COLUMN auth_blocked INTEGER NOT NULL DEFAULT 0
  CHECK (auth_blocked IN (0,1));

CREATE INDEX IF NOT EXISTS idx_steps_retry_eligibility
  ON steps(status, next_attempt_at, lease_until);
```

- [ ] **Step 4: Run migration tests**

Run:

```powershell
python -m unittest bridge.tests.test_database_migration -v
```

Expected: all tests pass, including preservation of the older wide/foreign-key migration test.

- [ ] **Step 5: Commit**

```powershell
git add migrations/0010_adaptive_bridge_runtime.sql bridge/tests/test_database_migration.py
git commit -m "feat: add adaptive bridge runtime schema"
```

## Task 2: Define and persist the bridge runtime contract

**Files:**

- Create: `src/worker/bridge-runtime.ts`
- Create: `src/worker/bridge-runtime.test.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`

- [ ] **Step 1: Write failing contract tests**

Create `src/worker/bridge-runtime.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { parseBridgeRuntime } from "./bridge-runtime";

describe("parseBridgeRuntime", () => {
  it("maps an old heartbeat to safe single-channel defaults", () => {
    expect(parseBridgeRuntime({})).toEqual({
      mode: "single",
      maxWorkers: 1,
      activeWorkers: 0,
      degradedUntil: null,
      degradeReason: null,
      authBlocked: false,
    });
  });

  it("accepts a bounded dual-channel runtime report", () => {
    expect(parseBridgeRuntime({
      mode: "dual",
      maxWorkers: 2,
      activeWorkers: 2,
      degradedUntil: null,
      degradeReason: null,
      authBlocked: false,
    })).toMatchObject({ mode: "dual", maxWorkers: 2, activeWorkers: 2 });
  });

  it.each([
    { mode: "fast" },
    { mode: "dual", maxWorkers: 3, activeWorkers: 0 },
    { mode: "dual", maxWorkers: 2, activeWorkers: 3 },
    { mode: "single_protection", maxWorkers: 1, activeWorkers: 1, degradeReason: "x".repeat(257) },
  ])("rejects unsafe runtime payload %#", (value) => {
    expect(parseBridgeRuntime(value)).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run:

```powershell
npm.cmd test -- src/worker/bridge-runtime.test.ts
```

Expected: FAIL because `bridge-runtime.ts` does not exist.

- [ ] **Step 3: Implement the pure parser**

Create `src/worker/bridge-runtime.ts`:

```ts
export type BridgeMode = "single" | "dual" | "single_protection" | "auth_blocked";

export type BridgeRuntime = {
  mode: BridgeMode;
  maxWorkers: 1 | 2;
  activeWorkers: number;
  degradedUntil: string | null;
  degradeReason: string | null;
  authBlocked: boolean;
};

const legacyRuntime: BridgeRuntime = {
  mode: "single",
  maxWorkers: 1,
  activeWorkers: 0,
  degradedUntil: null,
  degradeReason: null,
  authBlocked: false,
};

export function parseBridgeRuntime(value: Record<string, unknown>): BridgeRuntime | null {
  const runtimeKeys = ["mode", "maxWorkers", "activeWorkers", "degradedUntil", "degradeReason", "authBlocked"];
  if (runtimeKeys.every((key) => value[key] === undefined)) return legacyRuntime;

  const modes = new Set<unknown>(["single", "dual", "single_protection", "auth_blocked"]);
  if (!modes.has(value.mode)) return null;
  if (value.maxWorkers !== 1 && value.maxWorkers !== 2) return null;
  if (!Number.isInteger(value.activeWorkers) || Number(value.activeWorkers) < 0 || Number(value.activeWorkers) > 2) return null;
  if (value.degradedUntil !== null && typeof value.degradedUntil !== "string") return null;
  if (value.degradeReason !== null && (typeof value.degradeReason !== "string" || value.degradeReason.length > 256)) return null;
  if (typeof value.authBlocked !== "boolean") return null;

  return {
    mode: value.mode as BridgeMode,
    maxWorkers: value.maxWorkers,
    activeWorkers: Number(value.activeWorkers),
    degradedUntil: value.degradedUntil as string | null,
    degradeReason: value.degradeReason as string | null,
    authBlocked: value.authBlocked,
  };
}
```

- [ ] **Step 4: Add a failing authenticated route test**

Extend the existing bridge-status test in `src/worker/router.test.ts` so the expected JSON includes:

```ts
expect(await bridge.json()).toMatchObject({
  online: true,
  mode: "dual",
  maxWorkers: 2,
  activeWorkers: 1,
  degradedUntil: null,
  degradeReason: null,
  authBlocked: false,
});
```

Before reading status, send a bridge heartbeat containing the same runtime fields. Expected initial failure: the status response omits them.

- [ ] **Step 5: Persist and return runtime fields**

In `src/worker/router.ts`:

1. Import `parseBridgeRuntime`.
2. Parse the heartbeat body after validating models and timestamp.
3. Return `400 invalid-runtime` when it returns `null`.
4. Extend the `INSERT ... ON CONFLICT` statement with:

```sql
mode,max_workers,active_workers,degraded_until,degrade_reason,auth_blocked
```

5. Extend `/api/bridge/status` to return camel-case runtime fields. When no row exists, return safe single-channel defaults.

- [ ] **Step 6: Run Worker tests**

Run:

```powershell
npm.cmd test -- src/worker/bridge-runtime.test.ts src/worker/router.test.ts
```

Expected: all selected tests pass.

- [ ] **Step 7: Commit**

```powershell
git add src/worker/bridge-runtime.ts src/worker/bridge-runtime.test.ts src/worker/router.ts src/worker/router.test.ts
git commit -m "feat: persist adaptive bridge status"
```

## Task 3: Schedule transient retries without blocking the queue

**Files:**

- Create: `src/worker/retry-policy.ts`
- Create: `src/worker/retry-policy.test.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/image-routes.test.ts`

- [ ] **Step 1: Write failing retry-policy tests**

Create `src/worker/retry-policy.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { bridgeRetryDecision } from "./retry-policy";

describe("bridgeRetryDecision", () => {
  it.each([401, 403])("never retries authentication HTTP %s", (status) => {
    expect(bridgeRetryDecision({ status, errorKind: "authentication", retryCount: 0, random: 0.5 }))
      .toEqual({ retryable: false, delayMs: null });
  });

  it.each([
    [0, 30_000],
    [1, 60_000],
    [2, 120_000],
  ])("uses bounded transient backoff for retry %s", (retryCount, delayMs) => {
    expect(bridgeRetryDecision({ status: 500, errorKind: "upstream", retryCount, random: 0.5 }))
      .toEqual({ retryable: true, delayMs });
  });

  it("stops after four total transient attempts", () => {
    expect(bridgeRetryDecision({ status: 500, errorKind: "upstream", retryCount: 3, random: 0.5 }))
      .toEqual({ retryable: false, delayMs: null });
  });

  it("keeps jitter within twenty percent", () => {
    expect(bridgeRetryDecision({ status: 429, errorKind: "rate_limit", retryCount: 0, random: 0 }).delayMs).toBe(24_000);
    expect(bridgeRetryDecision({ status: 429, errorKind: "rate_limit", retryCount: 0, random: 1 }).delayMs).toBe(36_000);
  });
});
```

- [ ] **Step 2: Run the tests and verify failure**

Run:

```powershell
npm.cmd test -- src/worker/retry-policy.test.ts
```

Expected: FAIL because `bridgeRetryDecision` is missing.

- [ ] **Step 3: Implement the pure retry policy**

Create `src/worker/retry-policy.ts`:

```ts
type RetryInput = {
  status?: number;
  errorKind?: string;
  retryCount: number;
  random?: number;
};

const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const authKinds = new Set(["authentication", "auth"]);
const transientKinds = new Set(["upstream", "rate_limit"]);

export function bridgeRetryDecision(input: RetryInput): { retryable: boolean; delayMs: number | null } {
  const auth = input.status === 401 || input.status === 403 || authKinds.has(input.errorKind ?? "");
  if (auth) return { retryable: false, delayMs: null };

  const transient = transientStatuses.has(Number(input.status))
    || (input.status === undefined && transientKinds.has(input.errorKind ?? ""));
  const retryLimit = transient ? 3 : 1;
  if (input.retryCount >= retryLimit) return { retryable: false, delayMs: null };

  const base = transient ? [30_000, 60_000, 120_000][Math.min(input.retryCount, 2)] : 30_000;
  const random = Math.min(1, Math.max(0, input.random ?? Math.random()));
  return { retryable: true, delayMs: Math.round(base * (0.8 + random * 0.4)) };
}
```

- [ ] **Step 4: Add failing route tests**

Extend `src/worker/image-routes.test.ts` with tests that:

- capture `next_attempt_at` after a retryable 500;
- assert it is 24–36 seconds after the callback time for the first retry;
- assert a pending step with a future `next_attempt_at` is not returned by `/api/bridge/claim`;
- assert the same step becomes claimable after the fake clock passes the timestamp;
- assert manual retry clears `next_attempt_at`;
- assert successful completion clears `next_attempt_at`.

Use the existing fake DB and add `next_attempt_at?: string | null` to its step records. Add an explicit eligibility regression test (adapt the existing seeded job/scene helpers rather than creating a second fake DB):

```ts
it("does not claim a retry before next_attempt_at", async () => {
  const context = setupImageRouteTest();
  const step = context.seedPendingReplaceStep({
    id: "step-retry",
    next_attempt_at: "2999-01-01T00:00:00.000Z",
  });

  const blocked = await context.claim();
  expect((await blocked.json() as { step: unknown }).step).toBeNull();

  step.next_attempt_at = "2000-01-01T00:00:00.000Z";
  const ready = await context.claim();
  expect((await ready.json() as { step: { id: string } }).step.id).toBe("step-retry");
});
```

- [ ] **Step 5: Apply delayed eligibility in the router**

Modify `src/worker/router.ts`:

- replace inline retry classification with `bridgeRetryDecision`;
- set `next_attempt_at` to `new Date(Date.now() + delayMs).toISOString()` only for retryable failures;
- set it to `NULL` for terminal failures, successful completion, and manual retry;
- add this condition to the atomic claim subquery:

```sql
AND (steps.next_attempt_at IS NULL OR steps.next_attempt_at<=?)
```

- clear `next_attempt_at` when the step is claimed;
- bind the same `nowIso` used for lease checks.

- [ ] **Step 6: Run focused Worker tests**

Run:

```powershell
npm.cmd test -- src/worker/retry-policy.test.ts src/worker/image-routes.test.ts
```

Expected: all selected tests pass, including existing claim-token and four-attempt retry tests.

- [ ] **Step 7: Commit**

```powershell
git add src/worker/retry-policy.ts src/worker/retry-policy.test.ts src/worker/router.ts src/worker/image-routes.test.ts
git commit -m "feat: delay transient bridge retries"
```

## Task 4: Add a configurable local image API timeout and enriched heartbeat

**Files:**

- Modify: `bridge/client.py`
- Modify: `bridge/tests/test_bridge.py`
- Modify: `bridge/tests/test_task6_quality.py`

- [ ] **Step 1: Write failing client tests**

Add this helper and the two tests:

```python
class FakeUrlResponse:
    def __init__(self, status, body):
        self.status = status
        self.body = body
        self.headers = {}

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, limit=-1):
        return self.body if limit < 0 else self.body[:limit]

def test_heartbeat_sends_runtime_without_exposing_credentials(self):
    transport = T([(200, b"", {})])
    client = BridgeClient("https://worker.example", "bridge-secret", "api-secret", transport)
    client.heartbeat(["gpt-image-2"], runtime={
        "mode": "dual",
        "maxWorkers": 2,
        "activeWorkers": 1,
        "degradedUntil": None,
        "degradeReason": None,
        "authBlocked": False,
    })
    payload = json.loads(transport.calls[0][3])
    self.assertEqual(payload["mode"], "dual")
    self.assertEqual(payload["activeWorkers"], 1)
    self.assertNotIn("bridge-secret", json.dumps(payload))
    self.assertNotIn("api-secret", json.dumps(payload))

@patch("bridge.client.urllib.request.urlopen")
def test_local_image_request_uses_configured_timeout(self, urlopen):
    response = FakeUrlResponse(200, b'{"data":[{"b64_json":"iVBORw0KGgo="}]}')
    urlopen.return_value = response
    client = BridgeClient(
        "https://worker.example",
        "bridge",
        "api",
        UrlTransport(),
        local_api_timeout_seconds=1800,
    )
    client.generate("prompt", "model", "square")
    self.assertEqual(urlopen.call_args.kwargs["timeout"], 1800)
```



- [ ] **Step 2: Run the tests and verify failure**

Run:

```powershell
python -m unittest bridge.tests.test_bridge bridge.tests.test_task6_quality -v
```

Expected: FAIL because `heartbeat(runtime=...)` and `local_api_timeout_seconds` are not supported.

- [ ] **Step 3: Implement timeout-aware local requests**

In `bridge/client.py`:

- add `timeout_seconds=None` to `UrlTransport.request`;
- select `timeout = self.default_timeout_seconds` unless explicitly overridden;
- add `local_api_timeout_seconds: int = 1800` to `BridgeClient`;
- route only `/images/generations` and `/images/edits` through:

```python
def _local_request(self, method, url, headers, body):
    if isinstance(self.transport, UrlTransport):
        return self.transport.request(
            method,
            url,
            headers,
            body,
            timeout_seconds=self.local_api_timeout_seconds,
        )
    return self.transport.request(method, url, headers, body)
```

Keep Worker claims, heartbeats, asset downloads, and result uploads on their existing shorter timeout.

- [ ] **Step 4: Enrich heartbeat compatibly**

Change the signature to:

```python
def heartbeat(self, models, claim_token=None, runtime=None):
```

Start with the existing `models`, `timestamp`, and optional `claimToken` fields. Merge only the six allow-listed runtime keys when `runtime` is a dictionary. Retain the existing 64 KiB payload cap.

- [ ] **Step 5: Replace obsolete 300-second circuit assertions**

Delete the two tests that expect `[30, 60, 300]` from `bridge/tests/test_task6_quality.py`. Keep unrelated error-classification tests, and add:

```python
def test_network_timeout_is_classified_as_transient_upstream(self):
    status, error_kind = failure_details(TimeoutError("image request timed out"))
    self.assertIsNone(status)
    self.assertEqual(error_kind, "upstream")
```

Import `failure_details` from `bridge.concurrency`.

- [ ] **Step 6: Run bridge client tests**

Run:

```powershell
python -m unittest bridge.tests.test_bridge bridge.tests.test_task6_quality -v
```

Expected: all tests pass.

- [ ] **Step 7: Commit**

```powershell
git add bridge/client.py bridge/tests/test_bridge.py bridge/tests/test_task6_quality.py
git commit -m "feat: bound local image requests"
```

## Task 5: Implement the adaptive concurrency state machine

**Files:**

- Create: `bridge/concurrency.py`
- Create: `bridge/tests/test_adaptive_concurrency.py`

- [ ] **Step 1: Write the failing state-machine tests**

Create `bridge/tests/test_adaptive_concurrency.py` using a mutable fake epoch clock. Cover:

```python
class AdaptiveConcurrencyTests(unittest.TestCase):
    def test_starts_dual_and_never_exceeds_configured_capacity(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock.time)
        self.assertEqual(controller.capacity, 2)
        self.assertEqual(controller.snapshot(active_workers=2)["mode"], "dual")

    def test_any_429_enters_five_minute_single_protection(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock.time)
        controller.record_failure(status=429, error_kind="rate_limit")
        self.assertEqual(controller.capacity, 1)
        self.assertEqual(controller.snapshot(1)["mode"], "single_protection")
        self.assertEqual(controller.snapshot(1)["degradeReason"], "rate_limit")

    def test_two_transient_errors_in_ten_minutes_degrade(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock.time)
        controller.record_failure(status=500, error_kind="upstream")
        clock.advance(599)
        controller.record_failure(status=503, error_kind="upstream")
        self.assertEqual(controller.capacity, 1)

    def test_recovers_only_after_cooldown_and_three_successes(self):
        clock = FakeClock()
        controller = AdaptiveConcurrencyController(max_workers=2, now=clock.time)
        controller.record_failure(status=429, error_kind="rate_limit")
        controller.record_success()
        clock.advance(300)
        controller.record_success()
        controller.record_success()
        self.assertEqual(controller.capacity, 1)
        controller.record_success()
        self.assertEqual(controller.capacity, 2)

    def test_auth_failure_blocks_claims_until_model_probe_recovers(self):
        controller = AdaptiveConcurrencyController(max_workers=2)
        controller.record_failure(status=401, error_kind="authentication")
        self.assertEqual(controller.capacity, 0)
        self.assertTrue(controller.snapshot(0)["authBlocked"])
        controller.clear_auth_block()
        self.assertEqual(controller.capacity, 2)
```

- [ ] **Step 2: Run the tests and verify failure**

Run:

```powershell
python -m unittest bridge.tests.test_adaptive_concurrency -v
```

Expected: FAIL because `bridge.concurrency` does not exist.

- [ ] **Step 3: Implement the controller**

Create `bridge/concurrency.py` with this public behavior:

```python
from __future__ import annotations
import http.client
import re
import time
import urllib.error
from collections import deque
from datetime import datetime, timezone

AUTH_STATUSES = {401, 403}
TRANSIENT_STATUSES = {408, 429, 500, 502, 503, 504}
AUTH_KINDS = {"authentication", "auth"}
TRANSIENT_KINDS = {"upstream", "rate_limit"}

def failure_details(error):
    raw_status = getattr(error, "status", None) or getattr(error, "code", None)
    try:
        parsed_status = int(raw_status)
    except (TypeError, ValueError):
        parsed_status = None
    status = parsed_status if parsed_status in AUTH_STATUSES | TRANSIENT_STATUSES else None
    kind = getattr(error, "error_kind", None)
    if status in AUTH_STATUSES or kind in AUTH_KINDS:
        return status, "authentication"
    if status == 429 or kind == "rate_limit":
        return status, "rate_limit"
    if status in TRANSIENT_STATUSES or kind == "upstream":
        return status, "upstream"
    if isinstance(error, (TimeoutError, ConnectionError, http.client.RemoteDisconnected, urllib.error.URLError)):
        return None, "upstream"
    text = str(error)
    match = re.search(r"\bHTTP\s+(401|403|408|429|500|502|503|504)\b", text, re.I)
    if match:
        parsed = int(match.group(1))
        return parsed, "authentication" if parsed in AUTH_STATUSES else "rate_limit" if parsed == 429 else "upstream"
    if "unexpected eof" in text.lower() or "remote end closed" in text.lower():
        return None, "upstream"
    return None, None

class AdaptiveConcurrencyController:
    def __init__(self, max_workers=2, adaptive=True, now=time.time):
        if max_workers not in (1, 2):
            raise ValueError("max_workers must be 1 or 2")
        self.max_workers = max_workers
        self.adaptive = adaptive
        self._now = now
        self._transient_errors = deque()
        self._degraded_until = None
        self._degrade_reason = None
        self._recovery_successes = 0
        self._auth_blocked = False

    @property
    def capacity(self):
        if self._auth_blocked:
            return 0
        if self.max_workers == 1:
            return 1
        if not self.adaptive:
            return self.max_workers
        return 1 if self._degraded_until is not None else 2

    def record_failure(self, status=None, error_kind=None):
        if status in AUTH_STATUSES or error_kind in AUTH_KINDS:
            self._auth_blocked = True
            return
        transient = status in TRANSIENT_STATUSES or error_kind in TRANSIENT_KINDS
        if not transient:
            return
        now = self._now()
        while self._transient_errors and self._transient_errors[0] < now - 600:
            self._transient_errors.popleft()
        self._transient_errors.append(now)
        should_degrade = status == 429 or self._degraded_until is not None or len(self._transient_errors) >= 2
        if should_degrade and self.max_workers == 2 and self.adaptive:
            self._degraded_until = now + 300
            self._degrade_reason = "rate_limit" if status == 429 or error_kind == "rate_limit" else "upstream"
            self._recovery_successes = 0

    def record_success(self):
        if self._degraded_until is None or self._now() < self._degraded_until:
            return
        self._recovery_successes += 1
        if self._recovery_successes >= 3:
            self._degraded_until = None
            self._degrade_reason = None
            self._recovery_successes = 0
            self._transient_errors.clear()

    def clear_auth_block(self):
        self._auth_blocked = False

    def snapshot(self, active_workers):
        if not 0 <= active_workers <= 2:
            raise ValueError("active_workers must be between 0 and 2")
        if self._auth_blocked:
            mode = "auth_blocked"
        elif self.max_workers == 1:
            mode = "single"
        elif not self.adaptive:
            mode = "dual"
        elif self._degraded_until is not None:
            mode = "single_protection"
        else:
            mode = "dual"
        degraded_until = None
        if self._degraded_until is not None:
            degraded_until = datetime.fromtimestamp(self._degraded_until, timezone.utc).isoformat().replace("+00:00", "Z")
        return {
            "mode": mode,
            "maxWorkers": self.max_workers,
            "activeWorkers": active_workers,
            "degradedUntil": degraded_until,
            "degradeReason": self._degrade_reason,
            "authBlocked": self._auth_blocked,
        }
```

The injected `now` callable keeps all tests free of real sleeps.

- [ ] **Step 4: Run controller tests**

Run:

```powershell
python -m unittest bridge.tests.test_adaptive_concurrency -v
```

Expected: all state-machine tests pass.

- [ ] **Step 5: Commit**

```powershell
git add bridge/concurrency.py bridge/tests/test_adaptive_concurrency.py
git commit -m "feat: add adaptive concurrency controller"
```

## Task 6: Replace the serial bridge loop with a two-slot scheduler

**Files:**

- Create: `bridge/scheduler.py`
- Create: `bridge/tests/test_bridge_scheduler.py`
- Modify: `bridge/runner.py`
- Modify: `bridge/tests/test_task6_quality.py`

- [ ] **Step 1: Write failing scheduler tests**

Use `threading.Event` gates instead of real network calls. Verify:

- two steps begin before either gate is released in dual mode;
- a third step is not claimed while two are active;
- protection mode starts only one step;
- one worker exception does not stop the other;
- a 429 outcome changes the next scheduling capacity to one;
- auth failure stops new claims;
- `stop_claiming()` prevents new work and `close(grace_seconds=...)` returns after the bounded grace period.

The core test shape:

```python
def test_dual_mode_runs_two_steps_without_claiming_a_third(self):
    client = FakeCoordinatorClient([step("one"), step("two"), step("three")])
    gates = {"one": threading.Event(), "two": threading.Event(), "three": threading.Event()}
    started = queue.Queue()

    scheduler = BridgeScheduler(
        coordinator=client,
        worker_factory=lambda: client,
        controller=AdaptiveConcurrencyController(max_workers=2),
        model="gpt-image-2",
        process=lambda _client, item, _model: (started.put(item["id"]), gates[item["id"]].wait()),
    )
    scheduler.tick()
    self.assertEqual({started.get(timeout=1), started.get(timeout=1)}, {"one", "two"})
    self.assertEqual(client.claim_count, 2)
```

- [ ] **Step 2: Run the tests and verify failure**

Run:

```powershell
python -m unittest bridge.tests.test_bridge_scheduler -v
```

Expected: FAIL because `bridge.scheduler` does not exist.

- [ ] **Step 3: Implement the scheduler**

Create `bridge/scheduler.py` with a coordinator-owned in-flight map and daemon workers:

```python
from __future__ import annotations
import queue
import threading
import time
from dataclasses import dataclass
from .concurrency import failure_details

@dataclass(frozen=True)
class WorkerOutcome:
    step_id: str
    error: Exception | None

class BridgeScheduler:
    def __init__(self, *, coordinator, worker_factory, controller, model, process, sleep=time.sleep):
        self.coordinator = coordinator
        self.worker_factory = worker_factory
        self.controller = controller
        self.model = model
        self.process = process
        self.sleep = sleep
        self._outcomes = queue.SimpleQueue()
        self._in_flight = {}
        self._claiming = True

    @property
    def active_workers(self):
        return len(self._in_flight)

    def _worker(self, step):
        error = None
        try:
            self.process(self.worker_factory(), step, self.model)
        except Exception as exc:
            error = exc
        finally:
            self._outcomes.put(WorkerOutcome(step_id=step["id"], error=error))

    def _drain_outcomes(self):
        while True:
            try:
                outcome = self._outcomes.get_nowait()
            except queue.Empty:
                return
            self._in_flight.pop(outcome.step_id, None)
            if outcome.error is None:
                self.controller.record_success()
            else:
                status, error_kind = failure_details(outcome.error)
                self.controller.record_failure(status=status, error_kind=error_kind)

    def tick(self):
        self._drain_outcomes()
        if not self._claiming:
            return
        while len(self._in_flight) < self.controller.capacity:
            step = self.coordinator.claim()
            if not step:
                break
            thread = threading.Thread(target=self._worker, args=(step,), daemon=True)
            self._in_flight[step["id"]] = thread
            thread.start()

    def stop_claiming(self):
        self._claiming = False

    def close(self, grace_seconds=10):
        self.stop_claiming()
        deadline = time.monotonic() + max(0, grace_seconds)
        while self._in_flight and time.monotonic() < deadline:
            self._drain_outcomes()
            if self._in_flight:
                self.sleep(0.05)
        self._drain_outcomes()
```

All claims remain on the coordinator thread. Each work item receives a fresh `BridgeClient`; `_process_with_heartbeat` is injected as `process`, so the scheduler remains independently testable. A completed second request is allowed to drain after protection mode lowers new capacity to one.

- [ ] **Step 4: Compose it in `bridge/runner.py`**

Add strict environment parsing:

```python
def bounded_int_env(name, default, minimum, maximum):
    raw = os.environ.get(name, str(default)).strip()
    try:
        value = int(raw)
    except ValueError as exc:
        raise SystemExit(f"invalid integer environment variable: {name}") from exc
    if not minimum <= value <= maximum:
        raise SystemExit(f"{name} must be between {minimum} and {maximum}")
    return value
```

Use:

- `CHANGYI_BRIDGE_MAX_WORKERS`, default `2`, allowed `1..2`;
- `CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS`, default `1800`, allowed `60..1800`;
- `CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY`, default `true`.

The coordinator loop must:

1. probe models and send enriched heartbeat every 10 seconds;
2. call `controller.clear_auth_block()` only after model discovery succeeds while auth-blocked;
3. call `scheduler.tick()`;
4. sleep at most one second when active and three seconds when idle;
5. on `KeyboardInterrupt`, stop claims and give in-flight daemon workers 10 seconds to finish.

- [ ] **Step 5: Remove the old serial/global-circuit loop**

Delete `consecutive`, the fixed `[30, 60, 300]` global sleeping behavior, and the direct serial call after `client.claim()`. Keep `process_step`, validation, structured failure reporting, and per-step renewal unchanged.

- [ ] **Step 6: Run all bridge tests**

Run:

```powershell
python -m unittest discover -s bridge/tests -p "test_*.py" -v
```

Expected: all tests pass; no test expects a global 300-second sleep.

- [ ] **Step 7: Commit**

```powershell
git add bridge/scheduler.py bridge/runner.py bridge/tests/test_bridge_scheduler.py bridge/tests/test_task6_quality.py
git commit -m "feat: run adaptive dual-channel bridge"
```

## Task 7: Add per-task timing and current-output summaries

**Files:**

- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.tasks.test.ts`
- Modify: `src/web/workbench/types.ts`
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/web/lib/workbench-api.tasks.test.ts`

- [ ] **Step 1: Write failing task-summary tests**

Extend `src/worker/router.tasks.test.ts` to expect:

```ts
expect(task).toMatchObject({
  averageSeconds: 420,
  claimedOutputNames: ["客厅A_01_正面.png", "客厅B_00_替换基础图.png"],
});
```

Seed completed steps with `started_at`/`finished_at` and two claimed steps with output names. Extend `src/web/lib/workbench-api.tasks.test.ts` to verify the same fields survive `listTasks`.

- [ ] **Step 2: Run tests and verify failure**

Run:

```powershell
npm.cmd test -- src/worker/router.tasks.test.ts src/web/lib/workbench-api.tasks.test.ts
```

Expected: FAIL because the summary fields do not exist.

- [ ] **Step 3: Extend the Worker task query**

In the `step_counts` CTE in `src/worker/router.ts`, add:

```sql
AVG(CASE
  WHEN steps.status='succeeded' AND steps.started_at IS NOT NULL AND steps.finished_at IS NOT NULL
  THEN (julianday(steps.finished_at)-julianday(steps.started_at))*86400
END) AS average_seconds
```

Add a correlated JSON subquery in the final select:

```sql
(SELECT json_group_array(claimed.output_name)
 FROM steps AS claimed
 WHERE claimed.job_id=filtered.id AND claimed.status='claimed') AS claimed_output_names
```

Map invalid/null averages to `null`, round valid averages to one decimal place, and parse the JSON array defensively to at most two strings.

- [ ] **Step 4: Extend TypeScript contracts**

Add to `TaskSummary`:

```ts
averageSeconds: number | null;
claimedOutputNames: string[];
```

Do not calculate ETA in the Worker because the effective capacity changes with bridge mode.

- [ ] **Step 5: Run focused summary tests**

Run:

```powershell
npm.cmd test -- src/worker/router.tasks.test.ts src/web/lib/workbench-api.tasks.test.ts
```

Expected: all selected tests pass.

- [ ] **Step 6: Commit**

```powershell
git add src/worker/router.ts src/worker/router.tasks.test.ts src/web/workbench/types.ts src/web/lib/workbench-api.ts src/web/lib/workbench-api.tasks.test.ts
git commit -m "feat: expose task throughput summaries"
```

## Task 8: Render compact bridge speed and ETA in the results page

**Files:**

- Modify: `src/web/workbench/service-status.ts`
- Modify: `src/web/workbench/service-status.test.ts`
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/web/lib/workbench-api.test.ts`
- Create: `src/web/workbench/BridgePerformanceStatus.tsx`
- Create: `src/web/workbench/BridgePerformanceStatus.test.tsx`
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/TaskCenter.test.tsx`
- Modify: `src/web/workbench/workbench.css`

- [ ] **Step 1: Extend strict bridge status tests**

Update the valid fixture to include:

```ts
{
  mode: "single_protection",
  maxWorkers: 2,
  activeWorkers: 1,
  degradedUntil: "2026-07-27T02:05:00.000Z",
  degradeReason: "rate_limit",
  authBlocked: false,
}
```

Add malformed cases for an unknown mode, `activeWorkers: 3`, and a non-boolean `authBlocked`.

- [ ] **Step 2: Implement the enriched `BridgeStatus` validator**

Extend `BridgeStatus` with the six runtime fields and export one strict parser:

```ts
export function parseBridgeStatus(value: unknown): BridgeStatus {
  if (!value || typeof value !== "object") throw new Error("桥接状态响应无效");
  const candidate = value as Record<string, unknown>;
  const modes = new Set(["single", "dual", "single_protection", "auth_blocked"]);
  const valid = typeof candidate.online === "boolean"
    && (candidate.lastHeartbeat === null || typeof candidate.lastHeartbeat === "string")
    && Array.isArray(candidate.models)
    && candidate.models.every((model) => typeof model === "string")
    && modes.has(String(candidate.mode))
    && (candidate.maxWorkers === 1 || candidate.maxWorkers === 2)
    && Number.isInteger(candidate.activeWorkers)
    && Number(candidate.activeWorkers) >= 0
    && Number(candidate.activeWorkers) <= 2
    && (candidate.degradedUntil === null || typeof candidate.degradedUntil === "string")
    && (candidate.degradeReason === null || (typeof candidate.degradeReason === "string" && candidate.degradeReason.length <= 256))
    && typeof candidate.authBlocked === "boolean";
  if (!valid) throw new Error("桥接状态响应无效");
  return candidate as BridgeStatus;
}
```

Use it in both `getBridgeStatus()` implementations. In `WorkbenchApi.getBridgeStatus`, parse the JSON instead of returning a type assertion:

```ts
const value: unknown = await response.json();
return parseBridgeStatus(value);
```

- [ ] **Step 3: Write failing component tests**

Create `BridgePerformanceStatus.test.tsx` covering:

- dual label `稳定加速：双通道`;
- protection label `保护模式：单通道`;
- auth label `授权已失效，请重新授权`;
- two current output names;
- success rate from succeeded/failed terminal steps;
- ETA computed as `(pending + claimed) * averageSeconds / effectiveCapacity`;
- recovery countdown based on injected `now`.

- [ ] **Step 4: Implement `BridgePerformanceStatus`**

The component accepts:

```ts
type BridgePerformanceStatusProps = {
  bridge: BridgeStatus | null;
  task: TaskSummary;
  now?: () => number;
};
```

Rules:

- effective capacity is `2` only for online `dual`, otherwise `1`;
- success rate is omitted until at least one success/failure exists;
- ETA is omitted when `averageSeconds` is null;
- claimed names are limited to the server-provided two;
- countdown never renders a negative value;
- no controls are added.

Implement the derived values directly in the component so the tests exercise the same formula shown to the user:

```tsx
const effectiveCapacity = bridge?.online && bridge.mode === "dual" ? 2 : 1;
const terminal = task.succeeded + task.failed;
const successRate = terminal > 0 ? Math.round((task.succeeded / terminal) * 100) : null;
const remaining = task.pending + task.claimed;
const etaSeconds = task.averageSeconds === null
  ? null
  : Math.ceil((remaining * task.averageSeconds) / effectiveCapacity);
const recoverySeconds = bridge?.degradedUntil
  ? Math.max(0, Math.ceil((Date.parse(bridge.degradedUntil) - (now ?? Date.now)()) / 1000))
  : null;
const modeLabel = bridge?.authBlocked
  ? "授权已失效，请重新授权"
  : bridge?.online && bridge.mode === "dual"
    ? "稳定加速：双通道"
    : bridge?.mode === "single_protection"
      ? "保护模式：单通道"
      : "单通道";

return (
  <section className="bridge-performance" aria-label="生图速度状态">
    <span className={`bridge-mode-pill bridge-mode-${bridge?.authBlocked ? "auth" : bridge?.mode === "dual" ? "dual" : "protection"}`}>
      {modeLabel}
    </span>
    {successRate === null ? null : <span>成功率 {successRate}%</span>}
    {etaSeconds === null ? null : <span>预计剩余 {formatDuration(etaSeconds)}</span>}
    {recoverySeconds === null ? null : <span>约 {formatDuration(recoverySeconds)} 后尝试恢复双通道</span>}
    {task.claimedOutputNames.slice(0, 2).map((name) => <small className="bridge-current-output" key={name}>{name}</small>)}
  </section>
);
```

- [ ] **Step 5: Integrate status polling into `TaskCenter`**

Add `getBridgeStatus(signal?: AbortSignal)` to `TaskCenterApi`. Poll it on the same 10-second cadence as the task list, keep the last successful bridge status if one refresh fails, and render `BridgePerformanceStatus`:

- in active task rows (`queued`/`running`/`paused`) as a compact mode line;
- in the selected task detail above existing statistics.

Do not add a new navigation page.

- [ ] **Step 6: Add focused CSS**

Add classes for:

- `.bridge-performance`
- `.bridge-mode-pill`
- `.bridge-mode-dual`
- `.bridge-mode-protection`
- `.bridge-mode-auth`
- `.bridge-current-output`

Reuse the existing green/amber/red workbench palette and keep task rows one compact card high.

- [ ] **Step 7: Run web tests**

Run:

```powershell
npm.cmd test -- src/web/workbench/service-status.test.ts src/web/workbench/BridgePerformanceStatus.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/lib/workbench-api.test.ts
```

Expected: all selected tests pass.

- [ ] **Step 8: Commit**

```powershell
git add src/web/workbench/service-status.ts src/web/workbench/service-status.test.ts src/web/lib/workbench-api.ts src/web/lib/workbench-api.test.ts src/web/workbench/BridgePerformanceStatus.tsx src/web/workbench/BridgePerformanceStatus.test.tsx src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/workbench.css
git commit -m "feat: show adaptive bridge performance"
```

## Task 9: Configure Windows startup and document rollback

**Files:**

- Modify: `scripts/start-image-bridge.ps1`
- Modify: `bridge/run_bridge.bat`
- Create: `docs/operations/adaptive-image-bridge.md`

- [ ] **Step 1: Add safe defaults to PowerShell startup**

Before launching Python:

```powershell
if ([string]::IsNullOrWhiteSpace($env:CHANGYI_BRIDGE_MAX_WORKERS)) {
    $env:CHANGYI_BRIDGE_MAX_WORKERS = "2"
}
if ([string]::IsNullOrWhiteSpace($env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS)) {
    $env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS = "1800"
}
if ([string]::IsNullOrWhiteSpace($env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY)) {
    $env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "true"
}
```

Do not print or write API keys.

- [ ] **Step 2: Add equivalent batch defaults**

Use `if "%NAME%"=="" set "NAME=value"` for the same three variables in `bridge/run_bridge.bat`.

- [ ] **Step 3: Write the operations runbook**

Document exact commands for:

- starting the bridge once;
- verifying exactly one `python -u -m bridge.runner` process;
- reading `/api/bridge/status` through the authenticated web page;
- switching to `CHANGYI_BRIDGE_MAX_WORKERS=1`;
- restarting the bridge after rollback;
- verifying no more than two claimed steps in D1;
- diagnosing 429, 500, `unexpected EOF`, and auth-blocked states.

- [ ] **Step 4: Verify scripts do not contain credentials**

Run:

```powershell
rg -n "Aa123456|Bearer [A-Za-z0-9_-]{12,}|CLI_PROXY_API_KEY\\s*=\\s*['\\\"]" scripts/start-image-bridge.ps1 bridge/run_bridge.bat docs/operations/adaptive-image-bridge.md
```

Expected: no matches.

- [ ] **Step 5: Commit**

```powershell
git add scripts/start-image-bridge.ps1 bridge/run_bridge.bat docs/operations/adaptive-image-bridge.md
git commit -m "docs: add adaptive bridge operations"
```

## Task 10: Full verification, deployment, and controlled pilot

**Files:**

- Verify all files from Tasks 1–9.
- Do not modify user images or create production tasks without the user's explicit small-batch submission.

- [ ] **Step 1: Run the complete local verification suite**

Run:

```powershell
python -m unittest discover -s bridge/tests -p "test_*.py" -v
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
```

Expected: zero Python failures, zero Vitest failures, TypeScript exit code 0, and Vite build exit code 0.

- [ ] **Step 2: Verify the migration locally**

Run:

```powershell
npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --local
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --local --command "PRAGMA table_info(steps); PRAGMA table_info(bridge_status)"
```

Expected: `next_attempt_at` exists and all six bridge runtime columns exist.

- [ ] **Step 3: Review the final diff**

Run:

```powershell
git diff --check HEAD~9..HEAD
git status --short
```

Expected: no whitespace errors; only known user-owned `__pycache__` and `.superpowers/brainstorm` paths may remain outside the committed implementation.

- [ ] **Step 4: Apply the production migration**

After explicit deployment approval, run:

```powershell
npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --remote
```

Expected: migration `0010_adaptive_bridge_runtime.sql` is applied once.

- [ ] **Step 5: Deploy the Worker and web assets**

Run:

```powershell
npx.cmd wrangler deploy
```

Expected: deployment succeeds for `app.changyicn.com` and prints a new Worker version ID.

- [ ] **Step 6: Restart exactly one local bridge**

Stop only existing `python -u -m bridge.runner` and its known wrapper, then start `scripts/start-image-bridge.ps1` with `-WindowStyle Hidden`. Verify:

```powershell
Get-CimInstance Win32_Process |
  Where-Object { $_.Name -eq "python.exe" -and $_.CommandLine -match "\\-m\\s+bridge\\.runner" } |
  Select-Object ProcessId,ParentProcessId,CommandLine
```

Expected: exactly one bridge Python process.

- [ ] **Step 7: Verify bridge runtime heartbeat**

Query D1:

```powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT mode,max_workers,active_workers,degraded_until,degrade_reason,auth_blocked,heartbeat_at FROM bridge_status WHERE singleton=1" --json
```

Expected: `mode='dual'`, `max_workers=2`, `active_workers` between 0 and 2, `auth_blocked=0`, and a heartbeat newer than 20 seconds.

- [ ] **Step 8: Establish the single-channel baseline**

Temporarily set `CHANGYI_BRIDGE_MAX_WORKERS=1`, restart the bridge, and ask the user to submit exactly three representative scene images using the normal upload page. Record the median successful step duration from D1:

The three-scene sofa pipeline must first report exactly 15 succeeded steps. Then query the middle value of those 15 durations from the most recent sofa job:

```sql
SELECT ROUND(seconds,1) AS median_step_seconds
FROM (
  SELECT (julianday(finished_at)-julianday(started_at))*86400 AS seconds
  FROM steps
  WHERE job_id=(
    SELECT id FROM jobs
    WHERE task_type='sofa_pipeline'
    ORDER BY created_at DESC
    LIMIT 1
  )
    AND status='succeeded'
    AND started_at IS NOT NULL
    AND finished_at IS NOT NULL
  ORDER BY seconds
  LIMIT 1 OFFSET 7
);
```

Do not reuse or overwrite prior successful results.

- [ ] **Step 9: Run the adaptive 10-scene pilot**

Restore `CHANGYI_BRIDGE_MAX_WORKERS=2`, restart the bridge, and ask the user to submit exactly ten representative scene images. During the pilot verify:

- claimed count never exceeds 2;
- the unit and Worker integration suites already prove 429 protection behavior; the production pilot must not inject faults into live proxy traffic;
- no output name appears twice as succeeded;
- replace dependencies complete before angle claims;
- final failed-step ratio is at most 5%;
- effective throughput is at least 1.5 times the recorded single-channel baseline when no transient errors occur.

- [ ] **Step 10: Apply the rollback gate**

If final failed steps exceed 5%, duplicate results appear, or claimed count exceeds 2:

1. set `CHANGYI_BRIDGE_MAX_WORKERS=1`;
2. restart the bridge;
3. leave successful results intact;
4. preserve Worker and CLIPROXY error evidence;
5. do not open the next large batch.

If all gates pass, keep adaptive dual-channel mode enabled for the next user-submitted batch.
