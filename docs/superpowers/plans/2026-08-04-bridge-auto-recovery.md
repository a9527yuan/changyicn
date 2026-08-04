# Bridge Auto-Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep CLIProxy and the local image bridge alive automatically, recover stale heartbeats without losing successful work, and prevent transient upstream failures from becoming terminal failures.

**Architecture:** A small PowerShell health library classifies local proxy, bridge process, and remote heartbeat evidence. The existing hidden repair script keeps two-strike state on disk, applies restart cooldowns, and repairs only the unhealthy service. The Worker retry policy treats recognized transient transport failures as pending indefinitely with capped backoff, while authentication and invalid-input failures remain terminal.

**Tech Stack:** PowerShell 5.1 Scheduled Tasks, Python bridge runtime, TypeScript Cloudflare Worker, Vitest, Python unittest.

---

### Task 1: Testable local health classification

**Files:**
- Create: `scripts/bridge-health.ps1`
- Create: `scripts/tests/verify-bridge-health.ps1`

- [ ] **Step 1: Write the failing test**

Create table-driven assertions that require `Get-ChangyiHealthDecision` to return `healthy`, `start_cli`, `start_bridge`, `retry_remote_check`, or `restart_bridge` from explicit booleans and consecutive stale-heartbeat counts. Add a redaction assertion that removes values associated with names matching `key`, `secret`, `token`, `cookie`, or `authorization`.

- [ ] **Step 2: Run test to verify it fails**

Run: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tests/verify-bridge-health.ps1`

Expected: FAIL because `scripts/bridge-health.ps1` or `Get-ChangyiHealthDecision` does not exist.

- [ ] **Step 3: Implement minimal health helpers**

Implement pure functions in `scripts/bridge-health.ps1`:

```powershell
function Get-ChangyiHealthDecision {
    param([bool]$CliAlive, [bool]$BridgeAlive, [ValidateSet('fresh','stale','unknown')][string]$Heartbeat, [int]$StaleCount)
    if (-not $CliAlive) { return 'start_cli' }
    if (-not $BridgeAlive) { return 'start_bridge' }
    if ($Heartbeat -eq 'unknown') { return 'retry_remote_check' }
    if ($Heartbeat -eq 'stale' -and $StaleCount -ge 2) { return 'restart_bridge' }
    if ($Heartbeat -eq 'stale') { return 'retry_remote_check' }
    return 'healthy'
}
```

Add a credential-safe event formatter that accepts only allowlisted event fields rather than serializing environment variables or HTTP headers.

- [ ] **Step 4: Run test to verify it passes**

Run: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tests/verify-bridge-health.ps1`

Expected: PASS with one final `Bridge health helpers verified.` line.

- [ ] **Step 5: Commit**

```powershell
git add scripts/bridge-health.ps1 scripts/tests/verify-bridge-health.ps1
git commit -m "feat: classify local bridge health"
```

### Task 2: Harden hidden auto-repair

**Files:**
- Modify: `scripts/repair-local-services.ps1`
- Modify: `scripts/tests/verify-autorepair-hidden.ps1`

- [ ] **Step 1: Extend the failing script test**

Require the repair script to dot-source `bridge-health.ps1`, persist only `staleCount` and `lastRestartAt` in `runtime/bridge-repair-state.json`, write bounded credential-free events to `runtime/bridge-repair.log`, use a five-minute restart cooldown, and require two consecutive stale-heartbeat checks before restarting the bridge.

- [ ] **Step 2: Run test to verify it fails**

Run: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tests/verify-autorepair-hidden.ps1`

Expected: FAIL because the current repair script checks only process existence.

- [ ] **Step 3: Implement the repair flow**

Use HTTP 200 or 401 from `http://127.0.0.1:8317/v1/models` as local liveness, query the production bridge-status endpoint when authenticated configuration is available, and classify an unreachable remote check as `unknown` instead of stale. For `restart_bridge`, call `Stop-ScheduledTask`, wait up to ten seconds for the old runner to exit, then call `Start-ScheduledTask`. Never clear database rows or output files.

- [ ] **Step 4: Add bounded logging**

Before appending, rotate `runtime/bridge-repair.log` to `.previous` when it exceeds 2 MiB. Log timestamp, decision, local liveness, heartbeat classification, stale count, and action result only.

- [ ] **Step 5: Run local script tests**

Run both:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tests/verify-bridge-health.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tests/verify-autorepair-hidden.ps1
```

Expected: both exit 0.

- [ ] **Step 6: Commit**

```powershell
git add scripts/repair-local-services.ps1 scripts/tests/verify-autorepair-hidden.ps1
git commit -m "fix: auto recover stale image bridge"
```

### Task 3: Preserve transient work indefinitely

**Files:**
- Modify: `src/worker/retry-policy.ts`
- Modify: `src/worker/retry-policy.test.ts`
- Modify: `src/worker/image-routes.test.ts`

- [ ] **Step 1: Write failing retry-policy tests**

Add tests showing retry counts 0, 4, 20, and 100 remain retryable for EOF, unexpected EOF, timeout, 408, 429, 500, 502, 503, and 504. Assert capped exponential backoff never exceeds 30 minutes. Assert 401, 403, `invalid reference image`, and unclassified errors remain terminal.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `npx.cmd vitest run src/worker/retry-policy.test.ts src/worker/image-routes.test.ts`

Expected: FAIL at retry count 4 because the current policy returns terminal failure.

- [ ] **Step 3: Implement the minimal retry change**

Remove the transient retry-count cutoff. Return retryable for only the explicit transient status/error-kind/error-message allowlist. Calculate backoff as `min(1800, 30 * 2^min(retryCount, 6))` seconds plus bounded jitter. Keep terminal classification unchanged for authentication and invalid input.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run: `npx.cmd vitest run src/worker/retry-policy.test.ts src/worker/image-routes.test.ts`

Expected: all focused tests pass.

- [ ] **Step 5: Commit**

```powershell
git add src/worker/retry-policy.ts src/worker/retry-policy.test.ts src/worker/image-routes.test.ts
git commit -m "fix: retain transient image work until success"
```

### Task 4: Install and verify Windows recovery tasks

**Files:**
- Create: `scripts/install-local-recovery.ps1`
- Create: `scripts/tests/verify-local-recovery-task.ps1`

- [ ] **Step 1: Write the failing configuration test**

Require `Changyi-CLIProxy`, `Changyi-ImageBridge`, and `Changyi-AutoRepair` to be enabled, use logon triggers, set `StartWhenAvailable=true`, `DisallowStartIfOnBatteries=false`, `StopIfGoingOnBatteries=false`, and configure restart-on-failure. Require AutoRepair to repeat every minute and launch the hidden VBS wrapper.

- [ ] **Step 2: Run test and verify RED**

Run: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tests/verify-local-recovery-task.ps1`

Expected: FAIL because AutoRepair is disabled and bridge battery settings are unsafe.

- [ ] **Step 3: Implement idempotent installer**

Create or update only the three named scheduled tasks. Preserve their existing executable paths and secrets. Set safe settings, enable AutoRepair, and start CLIProxy and bridge only when their health checks report missing.

- [ ] **Step 4: Apply the configuration**

Run: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-local-recovery.ps1`

Expected: summary lists all three tasks as enabled and battery-safe.

- [ ] **Step 5: Verify configuration and controlled recovery**

Run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tests/verify-local-recovery-task.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/tests/verify-autorepair-hidden.ps1
```

Then stop only `Changyi-ImageBridge`, run the repair script twice to satisfy the two-strike rule, and verify a single `bridge.runner` process plus a fresh heartbeat. Do not stop CLIProxy or alter completed task records.

- [ ] **Step 6: Run the full regression suite**

Run:

```powershell
npx.cmd vitest run --dir src
python -m unittest discover -s bridge/tests
python -m unittest bridge.test_full_workbench
npm.cmd run build
git diff --check
```

Expected: zero failures and a successful production build.

- [ ] **Step 7: Commit**

```powershell
git add scripts/install-local-recovery.ps1 scripts/tests/verify-local-recovery-task.ps1
git commit -m "feat: install resilient local image services"
```

### Task 5: Publish and recover existing transient failures

**Files:**
- No source files beyond Tasks 1-4.

- [ ] **Step 1: Publish the Worker**

Run: `npx.cmd wrangler deploy`

Expected: a new Cloudflare Worker version ID for `app.changyicn.com`.

- [ ] **Step 2: Requeue only recoverable failures**

Select failed steps whose error matches EOF, unexpected EOF, timeout, 408, 429, 500, 502, 503, or 504. Reset those steps and their `prerequisite-replace-failed` dependents to pending. Do not reset successful steps or `invalid reference image` failures.

- [ ] **Step 3: Verify live recovery**

Confirm a heartbeat newer than 20 seconds, AutoRepair enabled, one bridge process, CLIProxy listening on port 8317, and pending steps being claimed. Record before/after counts to prove successful results were preserved.

