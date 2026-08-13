# Side Angle and Throughput Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make future `side` outputs use the approved natural left-front 30-degree buyer-showcase view and safely resume the existing queue after restoring image authentication.

**Architecture:** Keep the existing `side` step kind, naming, database schema, and two-worker scheduler. Change only the fixed side prompt in `bridge/prompts.py`, protect it with a focused unit test, then recover CLIProxy authentication operationally and verify throughput from the existing bridge heartbeat and job rows.

**Tech Stack:** Python 3.12 `unittest`, CLIProxy OpenAI-compatible image API, Cloudflare Worker/D1, PowerShell scheduled task.

---

### Task 1: Lock the approved side-view contract

**Files:**
- Modify: `bridge/test_full_workbench.py`
- Test: `bridge/test_full_workbench.py`

- [ ] **Step 1: Replace the old broad side assertion with a failing contract test**

```python
def test_side_uses_natural_left_front_buyer_showcase_view(self):
    prompt = prompts.build_sofa_prompt("side")
    self.assertIn("左前约30度", prompt)
    self.assertIn("同时清楚呈现沙发正面和一个侧面", prompt)
    self.assertIn("成人视线高度", prompt)
    self.assertIn("禁止纯90度侧视", prompt)
    self.assertIn("保持原始宽高比", prompt)
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```powershell
python -m unittest bridge.test_full_workbench.PromptTests.test_side_uses_natural_left_front_buyer_showcase_view
```

Expected: `FAIL` because the current prompt only says `自然侧向平视视角`.

- [ ] **Step 3: Commit the failing test**

```powershell
git add bridge/test_full_workbench.py
git commit -m "test: define natural buyer-showcase side view"
```

### Task 2: Implement the 30-degree side prompt

**Files:**
- Modify: `bridge/prompts.py`
- Test: `bridge/test_full_workbench.py`

- [ ] **Step 1: Replace only `_ANGLE_RULES["side"]`**

```python
"side": (
    "在严格保持图片一主沙发及图片二装修场景所有设计不变的前提下，"
    "只改变相机为自然左前约30度、成人视线高度的平视买家秀视角，"
    "同时清楚呈现沙发正面和一个侧面，侧面结构明显但禁止纯90度侧视。"
    "完整保留主沙发款式、结构、尺寸比例、颜色、材质、纹理、缝线、坐垫、靠背、扶手、金属件、沙发脚和整体轮廓。"
    "保留场景装修、家具、构图和光线，避免广角拉伸、鱼眼、俯拍、仰拍、裁断沙发、过度近景、悬空、穿模和新增物品。"
    "保持原始宽高比，只输出一张独立图片。"
),
```

- [ ] **Step 2: Run the focused test and verify GREEN**

Run:

```powershell
python -m unittest bridge.test_full_workbench.PromptTests.test_side_uses_natural_left_front_buyer_showcase_view
```

Expected: `OK`.

- [ ] **Step 3: Run prompt and bridge regression tests**

Run:

```powershell
python -m unittest bridge.test_full_workbench
python -m unittest discover -s bridge/tests -p "test_*.py"
```

Expected: all tests pass.

- [ ] **Step 4: Commit the prompt change**

```powershell
git add bridge/prompts.py
git commit -m "feat: use natural 30 degree sofa side view"
```

### Task 3: Restore authentication without losing completed work

**Files:**
- No source-code changes.
- Runtime: `Changyi-ImageBridge` scheduled task and CLIProxy at `http://127.0.0.1:8317/v1`.

- [ ] **Step 1: Pause the bridge before interactive authentication**

Run:

```powershell
Stop-ScheduledTask -TaskName "Changyi-ImageBridge"
```

Expected: task state is `Ready`; completed D1 rows remain unchanged.

- [ ] **Step 2: Verify the local image API authentication state**

Run a sanitized model probe using `CLI_PROXY_API_KEY` from the user environment against `/v1/models`.

Expected: `200` with `gpt-image-2`. If the response reports `auth_unavailable`, open CLIProxy account authorization and let the user complete the provider login; never print credentials or OAuth codes.

- [ ] **Step 3: Verify one minimal image request**

Use `BridgeClient.generate("A white ceramic cube on a plain white background", "gpt-image-2", "square")` with a 120-second timeout.

Expected: validated PNG bytes. If the request fails with upstream EOF, use the existing Mihomo route recovery to select the next candidate and retry the probe once per candidate.

- [ ] **Step 4: Restart the two-worker bridge**

Run:

```powershell
Start-ScheduledTask -TaskName "Changyi-ImageBridge"
```

Expected heartbeat: `mode='dual'`, `max_workers=2`, `auth_blocked=0`.

### Task 4: Verify real queue progress and preserve successes

**Files:**
- No source-code changes.
- Remote state: D1 database `changyicn-sofa-pipeline`.

- [ ] **Step 1: Capture baseline counts for job `f09f8490-e715-44e1-a09b-24324f4994f7`**

Run a remote read-only query grouping `steps` by `status` and record the succeeded count.

Expected: existing succeeded rows remain at or above the baseline; they are never reset.

- [ ] **Step 2: Observe one processing interval**

Wait for a condition change, then query status counts and `bridge_status` again.

Expected: `active_workers` reaches 1 or 2 and the succeeded count increases without a concentrated burst of authentication failures.

- [ ] **Step 3: Retry only terminal transient failures if necessary**

Reset only failed rows belonging to the target job whose error kind is upstream/timeout/authentication after authentication is healthy. Do not reset successful rows and do not overwrite result asset keys.

- [ ] **Step 4: Final verification**

Run:

```powershell
python -m unittest discover -s bridge/tests -p "test_*.py"
npm.cmd exec vitest run -- --exclude ".worktrees/**"
npm.cmd run build
```

Expected: Python, frontend tests, and production build all pass; D1 shows a current heartbeat and increasing successful results.

