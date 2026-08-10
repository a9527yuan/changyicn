# Adaptive Triple-Channel Batch Replacement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run batch image replacement with three generation workers in healthy conditions, automatically protect at two or one workers during upstream instability, and upload scene assets with a bounded concurrency of three.

**Architecture:** Extend the existing single-process bridge controller into a 3→2→1 state machine while leaving `BridgeScheduler` responsible only for honoring controller capacity and step uniqueness. Keep CLIProxy credential rotation unchanged. Update the heartbeat contract and UI to report truthful triple/dual/single states, then raise the existing bounded browser upload pool from two to three. Defer progressive “generate before every upload completes” protocol changes until post-deployment measurements show that upload latency still prevents the 30% throughput target.

**Tech Stack:** Python 3.12 (`unittest`, bridge runner), TypeScript, React, Vitest, Cloudflare Worker/Hono, PowerShell startup scripts.

---

## File map

- `bridge/concurrency.py`: classify image failures and own the adaptive 3→2→1 capacity state.
- `bridge/scheduler.py`: unchanged production logic; tests prove it honors capacity three without duplicate claims.
- `bridge/runner.py`: accept three workers and ensure only generation outcomes affect adaptive quality statistics.
- `bridge/throughput.py`: retain real generation timing; add a bounded outcome window for success-rate reporting.
- `scripts/start-image-bridge.ps1`: production defaults (`3`, adaptive enabled).
- `scripts/start-image-bridge-resilient.ps1`: resilient launcher defaults (`3`, adaptive enabled).
- `docs/operations/adaptive-image-bridge.md`: operating, rollback, and acceptance instructions.
- `src/worker/bridge-runtime.ts`: validate heartbeat modes and worker bounds through three.
- `src/web/workbench/service-status.ts`: parse the same expanded contract in the browser.
- `src/web/workbench/BridgePerformanceStatus.tsx`: truthful triple/dual/single labels and active capacity.
- `src/web/workbench/WashStudio.tsx`: bounded scene/support upload pool of three.
- Existing adjacent `*.test.py`, `*.test.ts`, and `*.test.tsx` files: regression coverage.

### Task 1: Extend the adaptive controller to a safe 3→2→1 state machine

**Files:**
- Modify: `bridge/concurrency.py`
- Test: `bridge/tests/test_adaptive_concurrency.py`

- [ ] **Step 1: Replace dual-only expectations with failing triple-channel tests**

Add tests that instantiate `AdaptiveConcurrencyController(max_workers=3, adaptive=True, now=clock)`, assert initial `capacity == 3` and `mode == "triple"`, assert a `429` changes capacity to 2 and mode to `dual_protection`, and assert further transient failures can change capacity to 1 and mode to `single_protection`. Add validation cases accepting integer `3` and rejecting `0`, `4`, `True`, and `2.5`.

```python
def test_triple_degrades_to_dual_then_single(self):
    clock = Clock()
    controller = AdaptiveConcurrencyController(3, now=clock)
    self.assertEqual(3, controller.capacity)
    self.assertEqual("triple", controller.snapshot(0)["mode"])

    controller.record_failure(HttpFailure(429))
    self.assertEqual(2, controller.capacity)
    self.assertEqual("dual_protection", controller.snapshot(2)["mode"])

    controller.record_failure(TimeoutError("slow"))
    controller.record_failure(TimeoutError("slow again"))
    self.assertEqual(1, controller.capacity)
    self.assertEqual("single_protection", controller.snapshot(1)["mode"])
```

- [ ] **Step 2: Run the controller tests and verify the red state**

Run: `python -m pytest bridge/tests/test_adaptive_concurrency.py -q`

Expected: failures mention `max_workers must be 1 or 2`, missing `triple`, and active-worker bound 2.

- [ ] **Step 3: Implement explicit protection capacity and five-success recovery**

Change the constructor validation to `max_workers in (1, 2, 3)`. Replace the boolean-like `_degraded_until` interpretation with `_protection_capacity: int | None`. Healthy capacity is `max_workers`; first qualifying protection of a triple controller sets 2, and repeated transients during protection set 1. After the cooldown, five consecutive real generation successes raise capacity by one step; clear protection only after reaching `max_workers`.

```python
@property
def capacity(self):
    if self._auth_blocked:
        return 0
    if not self.adaptive:
        return self.max_workers
    return self._protection_capacity or self.max_workers

def _enter_protection(self, reason, now):
    current = self.capacity
    self._protection_capacity = max(1, current - 1)
    self._degraded_until = now + 300
    self._degrade_reason = reason
    self._recovery_successes = 0

def record_success(self):
    if self._protection_capacity is None or self._now() < self._degraded_until:
        return
    self._recovery_successes += 1
    if self._recovery_successes < 5:
        return
    next_capacity = min(self.max_workers, self._protection_capacity + 1)
    self._protection_capacity = None if next_capacity == self.max_workers else next_capacity
    self._degraded_until = None if self._protection_capacity is None else self._now() + 300
    self._recovery_successes = 0
```

Map modes as: auth blocked → `auth_blocked`; capacity 3 → `triple`; protected capacity 2 → `dual_protection`; capacity 2 without protection → `dual`; protected capacity 1 → `single_protection`; otherwise `single`. Validate `active_workers <= max_workers`.

- [ ] **Step 4: Run the controller suite**

Run: `python -m pytest bridge/tests/test_adaptive_concurrency.py -q`

Expected: all tests pass.

- [ ] **Step 5: Commit the controller change**

```powershell
git add bridge/concurrency.py bridge/tests/test_adaptive_concurrency.py
git commit -m "feat: add adaptive triple-channel controller"
```

### Task 2: Prove the scheduler safely fills three slots

**Files:**
- Test: `bridge/tests/test_bridge_scheduler.py`
- Modify only if the test exposes a defect: `bridge/scheduler.py`

- [ ] **Step 1: Add a failing three-worker scheduler test**

Create four claimable steps and a controller with capacity three. Block workers on an event, call `tick()`, and assert exactly three unique step IDs are in flight while the fourth remains unclaimed. Release one worker, drain outcomes with another `tick()`, and assert exactly one replacement is claimed.

```python
def test_triple_mode_starts_three_and_never_claims_fourth(self):
    release = threading.Event()
    started = []
    def process(_worker, item, _model):
        started.append(item["id"])
        release.wait(timeout=2)
    scheduler = self.make_scheduler(
        [step("one"), step("two"), step("three"), step("four")],
        process,
        capacity=3,
    )
    scheduler.tick()
    wait_for(lambda: scheduler.active_workers == 3)
    self.assertEqual(3, len(set(started)))
    release.set()
```

- [ ] **Step 2: Run the focused test**

Run: `python -m pytest bridge/tests/test_bridge_scheduler.py -q`

Expected: the new test passes with existing generic capacity logic; if it fails, the failure must identify an actual scheduler defect before editing production code.

- [ ] **Step 3: Run scheduler regressions and commit**

Run: `python -m pytest bridge/tests/test_bridge_scheduler.py -q`

Expected: all tests pass.

```powershell
git add bridge/tests/test_bridge_scheduler.py bridge/scheduler.py
git commit -m "test: cover triple-channel bridge scheduling"
```

### Task 3: Wire triple-channel production defaults and isolate quality signals

**Files:**
- Modify: `bridge/runner.py`
- Modify: `scripts/start-image-bridge.ps1`
- Modify: `scripts/start-image-bridge-resilient.ps1`
- Test: `bridge/tests/test_task6_quality.py`
- Test: `bridge/tests/test_startup_route_config.py`

- [ ] **Step 1: Write failing environment and runner tests**

Assert `bounded_int_env("CHANGYI_BRIDGE_MAX_WORKERS", 3, 1, 3)` accepts three, the runner creates a controller with three workers, launch scripts set max workers to `3`, and adaptive concurrency to `true`. Add a spy-controller test proving model probes and heartbeat failures call `record_failure(..., quality=False)` while scheduler worker failures retain `quality=True`.

- [ ] **Step 2: Run the focused tests to verify failure**

Run: `python -m pytest bridge/tests/test_task6_quality.py bridge/tests/test_startup_route_config.py -q`

Expected: assertions fail on current maximum `2` and current adaptive value `false`.

- [ ] **Step 3: Implement production wiring**

Use:

```python
max_workers = bounded_int_env("CHANGYI_BRIDGE_MAX_WORKERS", 3, 1, 3)
adaptive = strict_bool_env("CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY", True)
```

Extend `record_failure` with keyword-only `quality=True`. Scheduler calls keep the default. Runner model-list, heartbeat, and coordinator transport failures call `controller.record_failure(exc, quality=False)` so infrastructure checks cannot lower the measured image success rate; authentication failures must still block capacity regardless of `quality`.

In both PowerShell launchers set:

```powershell
$env:CHANGYI_BRIDGE_MAX_WORKERS = "3"
$env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "true"
```

- [ ] **Step 4: Run bridge startup and quality regressions**

Run: `python -m pytest bridge/tests/test_task6_quality.py bridge/tests/test_startup_route_config.py -q`

Expected: all tests pass.

- [ ] **Step 5: Commit production wiring**

```powershell
git add bridge/runner.py scripts/start-image-bridge.ps1 scripts/start-image-bridge-resilient.ps1 bridge/tests/test_task6_quality.py bridge/tests/test_startup_route_config.py
git commit -m "feat: enable adaptive triple-channel bridge"
```

### Task 4: Expand the heartbeat contract without accepting unsafe values

**Files:**
- Modify: `src/worker/bridge-runtime.ts`
- Modify: `src/web/workbench/service-status.ts`
- Test: `src/worker/bridge-runtime.test.ts`
- Test: `src/web/workbench/service-status.test.ts`
- Test: `src/worker/router.test.ts`

- [ ] **Step 1: Add failing contract tests**

Add valid payloads for `{ mode: "triple", maxWorkers: 3, activeWorkers: 3 }` and `{ mode: "dual_protection", maxWorkers: 3, activeWorkers: 2 }`. Keep invalid cases for max workers 0/4, active workers 4, fractional workers, boolean workers, and unknown modes.

- [ ] **Step 2: Verify contract tests fail**

Run: `npm test -- src/worker/bridge-runtime.test.ts src/web/workbench/service-status.test.ts src/worker/router.test.ts`

Expected: triple and dual-protection payloads are rejected.

- [ ] **Step 3: Implement the expanded discriminated values**

Use the same type in both worker and browser modules:

```ts
export type BridgeMode = "single" | "dual" | "triple" | "single_protection" | "dual_protection" | "auth_blocked";
export type BridgeWorkerLimit = 1 | 2 | 3;
```

Accept only integer `activeWorkers` between zero and `maxWorkers`, not merely between zero and three. Preserve legacy heartbeat fallback as single-channel.

- [ ] **Step 4: Run contract and router tests**

Run: `npm test -- src/worker/bridge-runtime.test.ts src/web/workbench/service-status.test.ts src/worker/router.test.ts`

Expected: all tests pass.

- [ ] **Step 5: Commit the contract change**

```powershell
git add src/worker/bridge-runtime.ts src/worker/bridge-runtime.test.ts src/web/workbench/service-status.ts src/web/workbench/service-status.test.ts src/worker/router.test.ts
git commit -m "feat: report triple-channel bridge status"
```

### Task 5: Display truthful triple, dual-protection, and single-protection status

**Files:**
- Modify: `src/web/workbench/BridgePerformanceStatus.tsx`
- Test: `src/web/workbench/BridgePerformanceStatus.test.tsx`
- Update fixtures: `src/web/workbench/TaskCenter.test.tsx`
- Update fixtures: `src/web/workbench/SettingsPage.test.tsx`
- Update fixtures: `src/web/lib/workbench-api.test.ts`

- [ ] **Step 1: Add failing presentation tests**

Assert triple mode renders `高速模式：三通道` and `3/3`; dual protection renders `保护模式：双通道`; single protection retains `保护模式：单通道`; offline and auth-blocked states remain unchanged. Recovery countdown must appear for both protection modes.

- [ ] **Step 2: Run focused UI tests and verify failure**

Run: `npm test -- src/web/workbench/BridgePerformanceStatus.test.tsx`

Expected: triple and dual-protection labels are absent.

- [ ] **Step 3: Implement mode presentation**

```ts
if (bridge.mode === "triple") return { className: "bridge-mode-triple", label: "高速模式：三通道" };
if (bridge.mode === "dual_protection") return { className: "bridge-mode-protection", label: "保护模式：双通道" };
if (bridge.mode === "dual") return { className: "bridge-mode-dual", label: "稳定模式：双通道" };
if (bridge.mode === "single_protection") return { className: "bridge-mode-protection", label: "保护模式：单通道" };
```

Render active capacity from actual heartbeat values: `${bridge.activeWorkers}/${bridge.maxWorkers}`. Do not infer triple mode from local configuration.

- [ ] **Step 4: Run related UI tests**

Run: `npm test -- src/web/workbench/BridgePerformanceStatus.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/SettingsPage.test.tsx src/web/lib/workbench-api.test.ts`

Expected: all tests pass.

- [ ] **Step 5: Commit UI status changes**

```powershell
git add src/web/workbench/BridgePerformanceStatus.tsx src/web/workbench/BridgePerformanceStatus.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/SettingsPage.test.tsx src/web/lib/workbench-api.test.ts
git commit -m "feat: show adaptive bridge capacity"
```

### Task 6: Raise bounded batch uploads from two to three

**Files:**
- Modify: `src/web/workbench/WashStudio.tsx`
- Test: `src/web/workbench/WashStudio.test.tsx`

- [ ] **Step 1: Add a failing maximum-concurrency test**

Use deferred promises in the upload mock. Submit at least four scene files, assert three calls start before any promise resolves, assert the fourth does not start, resolve one promise, then assert the fourth starts. Also verify a failed upload records only that asset as failed and does not exceed three concurrent calls.

```ts
expect(sceneUpload).toHaveBeenCalledTimes(3);
expect(maxActiveUploads).toBe(3);
firstThree[0].resolve();
await waitFor(() => expect(sceneUpload).toHaveBeenCalledTimes(4));
```

- [ ] **Step 2: Run the focused test and verify current two-call behavior**

Run: `npm test -- src/web/workbench/WashStudio.test.tsx`

Expected: the new test sees only two initial scene uploads.

- [ ] **Step 3: Introduce one named upload limit and use it consistently**

At module scope add:

```ts
export const BATCH_UPLOAD_CONCURRENCY = 3;
```

Replace both support and scene calls from `runWithLimit(..., 2, ...)` to `runWithLimit(..., BATCH_UPLOAD_CONCURRENCY, ...)`. Keep product upload single and first. Do not change confirmation semantics in this task.

- [ ] **Step 4: Run all WashStudio tests**

Run: `npm test -- src/web/workbench/WashStudio.test.tsx`

Expected: all tests pass; measured upload concurrency never exceeds three.

- [ ] **Step 5: Commit bounded upload concurrency**

```powershell
git add src/web/workbench/WashStudio.tsx src/web/workbench/WashStudio.test.tsx
git commit -m "perf: upload batch scenes with three workers"
```

### Task 7: Update operations, run regressions, and benchmark before deployment

**Files:**
- Modify: `docs/operations/adaptive-image-bridge.md`
- Verify: all files changed in Tasks 1–6

- [ ] **Step 1: Document exact operating states and rollback**

Update the manual to require one runner, production defaults `MAX_WORKERS=3` and adaptive `true`, expected modes `triple`, `dual_protection`, `single_protection`, and rollback by restoring max workers to 2. State that three CLIProxy Codex auth files must be valid but never record their tokens.

- [ ] **Step 2: Run the full Python bridge suite**

Run: `python -m pytest bridge/tests -q`

Expected: zero failures.

- [ ] **Step 3: Run the full web/worker suite**

Run: `npm test`

Expected: zero failed test files and zero failed tests.

- [ ] **Step 4: Run typecheck and production build**

Run: `npm run typecheck`

Expected: exit code 0.

Run: `npm run build`

Expected: exit code 0 and Vite build completes.

- [ ] **Step 5: Commit operations documentation**

```powershell
git add docs/operations/adaptive-image-bridge.md
git commit -m "docs: operate adaptive triple-channel bridge"
```

- [ ] **Step 6: Deploy a small canary and collect truthful measurements**

Restart exactly one bridge runner with the updated resilient script. Submit a representative batch large enough to keep three workers occupied. Record from heartbeat/logs: mode, max workers, peak active workers, successful outputs, failed outputs, completion interval, and any 429/timeout/5xx events. Acceptance requires peak `3/3`, success rate at least 95%, and effective completion interval at least 30% better than the stored two-worker baseline.

- [ ] **Step 7: Apply the predetermined safety decision**

If success rate is below 95% or retry volume erases the throughput gain, set `CHANGYI_BRIDGE_MAX_WORKERS=2`, restart the single bridge runner, and retain all contract/UI/upload improvements. If success rate is at least 95% and throughput improves at least 30%, keep adaptive three-channel production defaults.

## Deferred follow-up: progressive scene activation

The approved design mentions starting generation before all scene uploads finish. The current server intentionally keeps a job in `draft` until every required asset exists, and upload routes reject non-draft jobs. Changing that rule requires a separate state-machine/API design covering queued jobs with incomplete assets, claim filtering by scene readiness, confirm idempotency, and restart recovery. It is deliberately excluded from this first implementation because generation is the dominant latency and the safe upload-pool change is independently deployable. Create that follow-up only if Task 7 measurements show upload latency prevents the agreed 30% throughput target.
