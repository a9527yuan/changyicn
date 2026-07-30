# GPT-Only Fast Image Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (\`- [ ]\`) syntax for tracking.

**Goal:** Route every image task directly through gpt-image-2, optimize temporary reference uploads, keep exactly two workers, and retry recoverable failures only once.

**Architecture:** Cloudflare remains the durable queue and the local bridge remains the only image executor. A focused Pillow preprocessing unit transforms reference bytes only at the API boundary; the router becomes GPT-only, production startup becomes fixed dual-channel, and Worker/UI policies are aligned with that runtime.

**Tech Stack:** Python 3.12, Pillow 12.2, unittest, TypeScript, Hono/Cloudflare Workers, React, Vitest, Wrangler/D1.

---

## File map

- Create bridge/image_preprocessing.py and bridge/tests/test_image_preprocessing.py for memory-only reference optimization.
- Modify bridge/image_routing.py and routing tests for direct GPT calls.
- Modify bridge/runner.py, startup scripts, and quality tests for fixed dual concurrency.
- Modify src/worker/retry-policy.ts and Worker tests for one recoverable retry.
- Modify website model policy/components/tests so GPT is the only required channel.
- Update docs/operations/adaptive-image-bridge.md, verify, deploy, restart, and smoke-test.

### Task 1: Temporary reference-image optimization

**Files:**
- Create: bridge/image_preprocessing.py
- Create: bridge/tests/test_image_preprocessing.py

- [ ] **Step 1: Write failing tests**

~~~python
from io import BytesIO
import unittest
from PIL import Image
from bridge.image_preprocessing import optimize_reference_image

def encoded(mode, size, fmt="PNG", **save):
    stream = BytesIO()
    color = (30, 60, 90, 128) if "A" in mode else (30, 60, 90)
    Image.new(mode, size, color).save(stream, fmt, **save)
    return stream.getvalue()

class ReferenceOptimizationTests(unittest.TestCase):
    def test_large_landscape_is_resized_to_2048_without_changing_ratio(self):
        result = optimize_reference_image(encoded("RGB", (4096, 2048)))
        with Image.open(BytesIO(result)) as image:
            self.assertEqual((2048, 1024), image.size)

    def test_small_unrotated_image_is_returned_unchanged(self):
        source = encoded("RGB", (1200, 800), "JPEG", quality=95)
        self.assertIs(source, optimize_reference_image(source))

    def test_transparent_image_keeps_alpha(self):
        result = optimize_reference_image(encoded("RGBA", (3000, 1500)))
        with Image.open(BytesIO(result)) as image:
            self.assertEqual(("RGBA", (2048, 1024)), (image.mode, image.size))

    def test_invalid_image_has_clear_error(self):
        with self.assertRaisesRegex(ValueError, "invalid reference image"):
            optimize_reference_image(b"not-an-image")
~~~

Add an EXIF orientation-6 case and assert transposed dimensions.

- [ ] **Step 2: Verify RED**

Run: python -m unittest bridge.tests.test_image_preprocessing -v
Expected: FAIL with ModuleNotFoundError.

- [ ] **Step 3: Implement the optimizer**

~~~python
from io import BytesIO
from PIL import Image, ImageOps, UnidentifiedImageError

MAX_REFERENCE_EDGE = 2048
ORIENTATION_TAG = 274

def optimize_reference_image(data: bytes, max_edge: int = MAX_REFERENCE_EDGE) -> bytes:
    if not isinstance(data, bytes) or not data:
        raise ValueError("invalid reference image")
    try:
        with Image.open(BytesIO(data)) as source:
            orientation = source.getexif().get(ORIENTATION_TAG, 1)
            if max(source.size) <= max_edge and orientation in (None, 1):
                return data
            image = ImageOps.exif_transpose(source)
            image.load()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ValueError("invalid reference image") from exc
    if max(image.size) > max_edge:
        image.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    output = BytesIO()
    alpha = image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info)
    if alpha:
        image.convert("RGBA").save(output, "PNG", optimize=True)
    else:
        image.convert("RGB").save(output, "JPEG", quality=95, optimize=True, progressive=True)
    return output.getvalue()
~~~

- [ ] **Step 4: Verify GREEN**

Run the Step 2 command. Expected: all preprocessing tests PASS.

- [ ] **Step 5: Commit**

~~~powershell
git add bridge/image_preprocessing.py bridge/tests/test_image_preprocessing.py
git commit -m "feat: optimize temporary image references"
~~~

### Task 2: GPT-only bridge routing

**Files:**
- Modify: bridge/image_routing.py
- Modify: bridge/tests/test_image_routing.py
- Modify: bridge/tests/test_runner_image_routing.py

- [ ] **Step 1: Write failing GPT-only tests**

Use a fake client whose gemini_image raises AssertionError. Assert reference tasks call edit_images once, prompt tasks call generate once, the model is gpt-image-2, and optimized references preserve order.

~~~python
def test_prompt_goes_directly_to_gpt_generation(self):
    client = FakeClient()
    result = render_image(client, [], "draw", "portrait", "gpt-image-2")
    self.assertEqual(PNG + b"generate", result)
    self.assertEqual(["generate"], [call[0] for call in client.calls])
~~~

- [ ] **Step 2: Verify RED**

Run: python -m unittest bridge.tests.test_image_routing bridge.tests.test_runner_image_routing -v
Expected: FAIL because the current implementation calls Gemini first.

- [ ] **Step 3: Implement direct GPT routing**

~~~python
from bridge.image_preprocessing import optimize_reference_image

GPT_IMAGE_MODEL = "gpt-image-2"

def render_image(client, images, prompt, ratio, model=GPT_IMAGE_MODEL):
    if model != GPT_IMAGE_MODEL:
        raise ValueError("unsupported image model")
    if images:
        optimized = [optimize_reference_image(image) for image in images]
        return client.edit_images(optimized, prompt, GPT_IMAGE_MODEL, ratio)
    return client.generate(prompt, GPT_IMAGE_MODEL, ratio)
~~~

Keep the runner's product/support/scene ordering unchanged and rename old fallback test descriptions.

- [ ] **Step 4: Verify GREEN**

Run the Step 2 command. Expected: PASS with no Gemini call.

- [ ] **Step 5: Commit**

~~~powershell
git add bridge/image_routing.py bridge/tests/test_image_routing.py bridge/tests/test_runner_image_routing.py
git commit -m "feat: route image work directly to GPT"
~~~

### Task 3: Fixed dual runtime and one recoverable retry

**Files:**
- Modify: bridge/runner.py
- Modify: bridge/tests/test_task6_quality.py
- Modify: scripts/start-image-bridge.ps1
- Modify: bridge/run_bridge.bat
- Modify: src/worker/retry-policy.ts
- Modify: src/worker/retry-policy.test.ts
- Modify: src/worker/image-routes.test.ts

- [ ] **Step 1: Write failing runtime and retry tests**

Assert the environment default is false:

~~~python
self.assertFalse(strict_bool_env("CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY", False))
~~~

Assert every recoverable status retries at retryCount 0, stops at retryCount 1, and an unclassified local error never retries:

~~~typescript
expect(bridgeRetryDecision({ status: 500, errorKind: "upstream", retryCount: 0, random: 0.5 }))
  .toEqual({ retryable: true, delayMs: 30_000 });
expect(bridgeRetryDecision({ status: 500, errorKind: "upstream", retryCount: 1, random: 0.5 }))
  .toEqual({ retryable: false, delayMs: null });
expect(bridgeRetryDecision({ retryCount: 0, random: 0.5 }))
  .toEqual({ retryable: false, delayMs: null });
~~~

Update Worker integration expectations from four total attempts to two.

- [ ] **Step 2: Verify RED**

Run:

~~~powershell
python -m unittest bridge.tests.test_task6_quality.EnvironmentTests -v
npm test -- src/worker/retry-policy.test.ts src/worker/image-routes.test.ts
~~~

Expected: FAIL on the old adaptive default and old retry limit.

- [ ] **Step 3: Implement fixed dual settings**

In runner.py use:

~~~python
adaptive = strict_bool_env("CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY", False)
~~~

In both startup scripts force:

~~~text
CHANGYI_BRIDGE_MAX_WORKERS=2
CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY=false
CLI_PROXY_IMAGE_MODEL=gpt-image-2
~~~

Implement one jittered 30-second retry:

~~~typescript
const transient = transientStatuses.has(Number(input.status))
  || (input.status === undefined && transientKinds.has(input.errorKind ?? ""));
if (!transient || input.retryCount >= 1) return { retryable: false, delayMs: null };
const random = Math.min(1, Math.max(0, input.random ?? Math.random()));
return { retryable: true, delayMs: Math.round(30_000 * (0.8 + random * 0.4)) };
~~~

Keep authentication errors non-retryable and claim-blocking.

- [ ] **Step 4: Verify GREEN**

Run the Step 2 commands. Expected: PASS.

- [ ] **Step 5: Commit**

~~~powershell
git add bridge/runner.py bridge/tests/test_task6_quality.py scripts/start-image-bridge.ps1 bridge/run_bridge.bat src/worker/retry-policy.ts src/worker/retry-policy.test.ts src/worker/image-routes.test.ts
git commit -m "feat: use fixed dual image workers"
~~~

### Task 4: Align the website with GPT-only readiness

**Files:**
- Modify: src/web/workbench/image-model-policy.ts
- Modify: src/web/workbench/image-model-policy.test.ts
- Modify: src/web/workbench/UploadWorkspace.tsx
- Modify: src/web/workbench/UploadWorkspace.test.tsx
- Modify: src/web/components/ImageStudio.tsx
- Modify: src/web/components/ImageStudio.test.tsx

- [ ] **Step 1: Write failing UI tests**

~~~typescript
expect(PRIMARY_IMAGE_MODEL).toBe("gpt-image-2");
expect(resolveImageModelPolicy(["gpt-image-2"])).toEqual({
  ready: true,
  primary: "gpt-image-2",
});
expect(resolveImageModelPolicy(["gemini-3.1-flash-image"]).ready).toBe(false);
~~~

Require GPT Image 2 and fixed dual-channel copy, reject Gemini/fallback copy, and permit creation when only gpt-image-2 is advertised.

- [ ] **Step 2: Verify RED**

Run: npm test -- src/web/workbench/image-model-policy.test.ts src/web/workbench/UploadWorkspace.test.tsx src/web/components/ImageStudio.test.tsx
Expected: FAIL because the UI currently requires Gemini.

- [ ] **Step 3: Implement GPT-only policy and copy**

~~~typescript
export const PRIMARY_IMAGE_MODEL = "gpt-image-2";

export function resolveImageModelPolicy(models: string[]) {
  return { ready: models.includes(PRIMARY_IMAGE_MODEL), primary: PRIMARY_IMAGE_MODEL };
}
~~~

Render GPT Image 2 with 固定双通道, change missing-model errors to the local GPT channel, and remove Gemini-first/fallback notices.

- [ ] **Step 4: Verify GREEN**

Run the Step 2 command. Expected: PASS.

- [ ] **Step 5: Commit**

~~~powershell
git add src/web/workbench/image-model-policy.ts src/web/workbench/image-model-policy.test.ts src/web/workbench/UploadWorkspace.tsx src/web/workbench/UploadWorkspace.test.tsx src/web/components/ImageStudio.tsx src/web/components/ImageStudio.test.tsx
git commit -m "feat: show GPT-only image channel"
~~~

### Task 5: Full verification, documentation, deployment

**Files:**
- Modify: docs/operations/adaptive-image-bridge.md

- [ ] **Step 1: Update operations documentation**

Document GPT model, two workers, adaptive=false, exactly one runner process, memory-only preprocessing, and mode=dual with activeWorkers 0–2. Remove Gemini cooldown/fallback instructions.

- [ ] **Step 2: Run complete verification**

~~~powershell
python -m unittest discover -s bridge -p "test*.py" -v
npm test
npm run typecheck
npm run build
~~~

Expected: every test passes, typecheck exits 0, and the production build completes.

- [ ] **Step 3: Scan for stale policy and secrets**

~~~powershell
rg -n "Gemini 主通道|GPT.*备用|gemini-3.1-flash-image" bridge/image_routing.py bridge/runner.py scripts/start-image-bridge.ps1 bridge/run_bridge.bat src/web docs/operations/adaptive-image-bridge.md
rg -n "Aa123456|Bearer [A-Za-z0-9_-]{12,}|CLI_PROXY_API_KEY\s*=\s*['\"]" bridge scripts src docs/operations
~~~

Expected: no production Gemini-first policy and no hard-coded credential. The isolated unused Gemini adapter/tests may remain.

- [ ] **Step 4: Commit documentation**

~~~powershell
git add docs/operations/adaptive-image-bridge.md
git commit -m "docs: operate GPT-only image bridge"
~~~

- [ ] **Step 5: Deploy and restart**

~~~powershell
npx.cmd wrangler deploy
Stop-ScheduledTask -TaskName "Changyi-ImageBridge"
Start-ScheduledTask -TaskName "Changyi-ImageBridge"
~~~

Expected: Wrangler prints a production version ID and exactly one python -u -m bridge.runner process restarts.

- [ ] **Step 6: Verify live runtime**

~~~powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT heartbeat_at,mode,max_workers,active_workers,degraded_until,degrade_reason,auth_blocked FROM bridge_status WHERE singleton=1; SELECT COUNT(*) AS claimed_count FROM steps WHERE status='claimed';"
~~~

Expected: fresh heartbeat, mode=dual, max_workers=2, active_workers and claimed_count between 0 and 2, auth_blocked=0. Submit one small real task and verify it succeeds without a new Gemini request in D:\cliproxy\auths\logs.
