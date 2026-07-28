# Gemini Primary Image Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route every image step through Gemini first, retry the same step once with GPT only for eligible Gemini failures, and start the next step with Gemini again.

**Architecture:** Add a focused Gemini-native request/response adapter beside the existing OpenAI-compatible client. Put per-step Gemini→GPT policy in a separate routing module, then make the runner use that module for prompt generation, reference editing, sofa replacement, and angle generation. The website submits Gemini as the fixed primary model while continuing to report GPT in service settings as the internal fallback.

**Tech Stack:** Python 3.12 standard library, `unittest`, React 19, TypeScript, Vitest, Cloudflare Workers/D1/KV, CLIProxyAPI 7.2.80.

---

## File map

- Create `bridge/gemini_image.py`: build native Gemini image requests, decode inline image responses, normalize Gemini HTTP errors.
- Create `bridge/image_routing.py`: implement one-step Gemini primary and GPT fallback policy.
- Modify `bridge/client.py`: expose a `gemini_image` method using the new adapter and existing transport/limits.
- Modify `bridge/runner.py`: route every image-producing step through `render_image`.
- Create `bridge/tests/test_gemini_image.py`: native Gemini adapter tests.
- Create `bridge/tests/test_image_routing.py`: fallback eligibility and per-step reset tests.
- Modify `bridge/tests/test_task6.py`: update runner call expectations without weakening existing completion/failure tests.
- Create `src/web/workbench/image-model-policy.ts`: shared web primary-model constant and availability helper.
- Modify `src/web/workbench/UploadWorkspace.tsx`: submit Gemini as the fixed primary and remove GPT from the ordinary task selector.
- Modify `src/web/workbench/UploadWorkspace.test.tsx`: verify Gemini primary behavior and missing-primary error behavior.
- Modify `src/web/components/ImageStudio.tsx`: make the legacy image studio prefer Gemini instead of GPT.
- Modify `src/web/components/ImageStudio.test.tsx`: verify the legacy default remains consistent.
- Modify `docs/operations/adaptive-image-bridge.md`: document primary/fallback environment and live checks.

### Task 1: Gemini-native request and response adapter

**Files:**
- Create: `bridge/gemini_image.py`
- Create: `bridge/tests/test_gemini_image.py`
- Modify: `bridge/client.py`

- [ ] **Step 1: Write failing request-shape and response-decoding tests**

```python
# bridge/tests/test_gemini_image.py
import base64
import json
import unittest

from bridge.client import BridgeClient

PNG = b"\x89PNG\r\n\x1a\n"


class FakeTransport:
    def __init__(self, response):
        self.response = response
        self.calls = []

    def request(self, method, url, headers=None, body=None):
        self.calls.append((method, url, headers or {}, body))
        return self.response


class GeminiImageClientTests(unittest.TestCase):
    def test_posts_native_gemini_request_with_ordered_images(self):
        encoded = base64.b64encode(PNG + b"result").decode()
        response = {
            "candidates": [{
                "content": {"parts": [{"inlineData": {
                    "mimeType": "image/png",
                    "data": encoded,
                }}]}
            }]
        }
        transport = FakeTransport((200, json.dumps(response).encode(), {}))
        client = BridgeClient("w", "b", "api-key", transport)

        result = client.gemini_image([PNG + b"one", PNG + b"two"], "replace", "source")

        self.assertEqual(result, PNG + b"result")
        method, url, headers, raw = transport.calls[0]
        self.assertEqual(method, "POST")
        self.assertEqual(
            url,
            "http://127.0.0.1:8317/v1beta/models/"
            "gemini-3.1-flash-image:generateContent",
        )
        self.assertEqual(headers["x-goog-api-key"], "api-key")
        body = json.loads(raw)
        parts = body["contents"][0]["parts"]
        self.assertEqual(parts[0], {"text": "replace"})
        self.assertEqual(
            [part["inlineData"]["data"] for part in parts[1:]],
            [
                base64.b64encode(PNG + b"one").decode(),
                base64.b64encode(PNG + b"two").decode(),
            ],
        )
        self.assertEqual(
            body["generationConfig"]["responseModalities"],
            ["TEXT", "IMAGE"],
        )
        self.assertNotIn("imageConfig", body["generationConfig"])

    def test_rejects_native_response_without_an_image(self):
        transport = FakeTransport((
            200,
            b'{"candidates":[{"content":{"parts":[{"text":"no image"}]}}]}',
            {},
        ))
        client = BridgeClient("w", "b", "a", transport)

        with self.assertRaisesRegex(Exception, "no image"):
            client.gemini_image([], "draw", "auto")

    def test_preserves_each_reference_mime_type(self):
        encoded = base64.b64encode(PNG + b"result").decode()
        response = {
            "candidates": [{
                "content": {"parts": [{"inlineData": {
                    "mimeType": "image/png",
                    "data": encoded,
                }}]}
            }]
        }
        transport = FakeTransport((200, json.dumps(response).encode(), {}))
        client = BridgeClient("w", "b", "a", transport)

        client.gemini_image(
            [b"\xff\xd8\xffjpeg", b"RIFF1234WEBPwebp"],
            "p",
            "source",
        )

        parts = json.loads(transport.calls[0][3])["contents"][0]["parts"][1:]
        self.assertEqual(
            [part["inlineData"]["mimeType"] for part in parts],
            ["image/jpeg", "image/webp"],
        )

    def test_maps_explicit_ratio_to_gemini_image_config(self):
        encoded = base64.b64encode(PNG + b"result").decode()
        response = {
            "candidates": [{
                "content": {"parts": [{"inlineData": {
                    "mimeType": "image/png",
                    "data": encoded,
                }}]}
            }]
        }
        transport = FakeTransport((200, json.dumps(response).encode(), {}))
        client = BridgeClient("w", "b", "a", transport)

        client.gemini_image([], "draw", "portrait")

        config = json.loads(transport.calls[0][3])["generationConfig"]
        self.assertEqual(config["imageConfig"], {"aspectRatio": "2:3"})
```

- [ ] **Step 2: Run the adapter tests and verify RED**

Run:

```powershell
python -m unittest bridge.tests.test_gemini_image -v
```

Expected: all four tests fail because `BridgeClient.gemini_image` does not exist.

- [ ] **Step 3: Add the minimal native adapter**

```python
# bridge/gemini_image.py
from __future__ import annotations

import base64
import binascii
import json

from .client import ImageResultError, MAX_JSON_BYTES, MAX_RESULT_BYTES, PNG_MAGIC

GEMINI_IMAGE_MODEL = "gemini-3.1-flash-image"


class GeminiImageResultError(ImageResultError):
    pass


def _mime_type(image: bytes) -> str:
    if image.startswith(PNG_MAGIC):
        return "image/png"
    if image.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(image) >= 12 and image[:4] == b"RIFF" and image[8:12] == b"WEBP":
        return "image/webp"
    raise ImageResultError("unsupported reference image format")


def build_gemini_image_body(images: list[bytes], prompt: str, ratio: str) -> bytes:
    parts = [{"text": prompt}]
    for image in images:
        parts.append({
            "inlineData": {
                "mimeType": _mime_type(image),
                "data": base64.b64encode(image).decode(),
            }
        })
    generation_config = {"responseModalities": ["TEXT", "IMAGE"]}
    aspect_ratio = {
        "square": "1:1",
        "landscape": "3:2",
        "wide": "3:2",
        "portrait": "2:3",
    }.get(ratio)
    if aspect_ratio:
        generation_config["imageConfig"] = {"aspectRatio": aspect_ratio}
    payload = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": generation_config,
    }
    return json.dumps(payload, separators=(",", ":")).encode()


def decode_gemini_image(raw: bytes) -> bytes:
    if len(raw) > MAX_JSON_BYTES:
        raise GeminiImageResultError("Gemini image response exceeds 60 MiB")
    try:
        payload = json.loads(raw)
    except (ValueError, UnicodeDecodeError) as exc:
        raise GeminiImageResultError("Gemini image response is invalid JSON") from exc
    for candidate in payload.get("candidates", []):
        for part in candidate.get("content", {}).get("parts", []):
            inline = part.get("inlineData") or part.get("inline_data")
            if not isinstance(inline, dict) or not isinstance(inline.get("data"), str):
                continue
            try:
                result = base64.b64decode(inline["data"], validate=True)
            except (binascii.Error, ValueError) as exc:
                raise GeminiImageResultError("Gemini returned invalid image data") from exc
            if len(result) > MAX_RESULT_BYTES:
                raise GeminiImageResultError("Gemini image exceeds 40 MiB")
            if not result.startswith(PNG_MAGIC):
                raise GeminiImageResultError("Gemini result is not PNG")
            return result
    raise GeminiImageResultError("Gemini response contained no image")
```

Add this method to `BridgeClient` in `bridge/client.py`:

```python
def gemini_image(self, images, prompt, ratio="source"):
    from .gemini_image import (
        GEMINI_IMAGE_MODEL,
        build_gemini_image_body,
        decode_gemini_image,
    )
    if not isinstance(images, list) or len(images) > 10:
        raise ImageResultError("Gemini accepts 0 to 10 reference images")
    if any(not isinstance(image, bytes) for image in images):
        raise ImageResultError("references must be bytes")
    if sum(map(len, images)) > MAX_REFERENCE_BYTES:
        raise ImageResultError("references exceed 60 MiB aggregate limit")
    base = self.local_api.rstrip("/")
    if base.endswith("/v1"):
        base = base[:-3]
    url = (
        f"{base}/v1beta/models/"
        f"{GEMINI_IMAGE_MODEL}:generateContent"
    )
    try:
        status, raw, _ = self._local_request(
            "POST",
            url,
            {
                "x-goog-api-key": self.api_key,
                "Content-Type": "application/json",
            },
            build_gemini_image_body(images, prompt, ratio),
        )
    except urllib.error.HTTPError as exc:
        raise LocalApiError(
            exc.code,
            f"Gemini image API returned HTTP {exc.code}",
        ) from exc
    if status >= 400:
        raise LocalApiError(status, f"Gemini image API returned HTTP {status}")
    return decode_gemini_image(raw)
```

- [ ] **Step 4: Run the adapter tests and verify GREEN**

Run:

```powershell
python -m unittest bridge.tests.test_gemini_image -v
```

Expected: 4 tests pass.

- [ ] **Step 5: Commit the adapter**

```powershell
git add bridge/gemini_image.py bridge/client.py bridge/tests/test_gemini_image.py
git commit -m "feat: add native Gemini image adapter"
```

### Task 2: Per-step Gemini→GPT fallback policy

**Files:**
- Create: `bridge/image_routing.py`
- Create: `bridge/tests/test_image_routing.py`

- [ ] **Step 1: Write failing routing tests**

```python
# bridge/tests/test_image_routing.py
import unittest
import urllib.error

from bridge.client import LocalApiError
from bridge.gemini_image import GeminiImageResultError
from bridge.image_routing import render_image


class FakeClient:
    def __init__(self, gemini=None, gpt=None):
        self.gemini_result = gemini
        self.gpt_result = gpt
        self.calls = []

    def gemini_image(self, images, prompt, ratio):
        self.calls.append(("gemini", images, prompt, ratio))
        if isinstance(self.gemini_result, Exception):
            raise self.gemini_result
        return self.gemini_result

    def edit_images(self, images, prompt, model, ratio):
        self.calls.append(("gpt-edit", images, prompt, model, ratio))
        if isinstance(self.gpt_result, Exception):
            raise self.gpt_result
        return self.gpt_result

    def generate(self, prompt, model, ratio):
        self.calls.append(("gpt-generate", prompt, model, ratio))
        if isinstance(self.gpt_result, Exception):
            raise self.gpt_result
        return self.gpt_result


class ImageRoutingTests(unittest.TestCase):
    def test_gemini_success_never_calls_gpt(self):
        client = FakeClient(gemini=b"gemini")
        self.assertEqual(
            render_image(client, [b"one"], "p", "source", "gpt-image-2"),
            b"gemini",
        )
        self.assertEqual([call[0] for call in client.calls], ["gemini"])

    def test_transient_gemini_failure_calls_gpt_once(self):
        client = FakeClient(
            gemini=LocalApiError(503, "unavailable"),
            gpt=b"gpt",
        )
        self.assertEqual(
            render_image(client, [b"one"], "p", "source", "gpt-image-2"),
            b"gpt",
        )
        self.assertEqual([call[0] for call in client.calls], ["gemini", "gpt-edit"])

    def test_prompt_generation_uses_gpt_generation_fallback(self):
        client = FakeClient(gemini=TimeoutError("timeout"), gpt=b"gpt")
        self.assertEqual(
            render_image(client, [], "p", "square", "gpt-image-2"),
            b"gpt",
        )
        self.assertEqual(
            [call[0] for call in client.calls],
            ["gemini", "gpt-generate"],
        )

    def test_input_and_auth_failures_do_not_call_gpt(self):
        for error in (
            LocalApiError(400, "bad request"),
            LocalApiError(401, "unauthorized"),
            LocalApiError(403, "forbidden"),
        ):
            with self.subTest(status=error.status):
                client = FakeClient(gemini=error)
                with self.assertRaises(LocalApiError):
                    render_image(client, [b"one"], "p", "source", "gpt-image-2")
                self.assertEqual([call[0] for call in client.calls], ["gemini"])

    def test_invalid_gemini_output_can_fall_back(self):
        client = FakeClient(
            gemini=GeminiImageResultError("Gemini response contained no image"),
            gpt=b"gpt",
        )
        self.assertEqual(
            render_image(client, [b"one"], "p", "source", "gpt-image-2"),
            b"gpt",
        )

    def test_each_render_starts_with_gemini_again(self):
        client = FakeClient(gemini=TimeoutError("timeout"), gpt=b"gpt")
        render_image(client, [b"one"], "p1", "source", "gpt-image-2")
        render_image(client, [b"two"], "p2", "source", "gpt-image-2")
        self.assertEqual(
            [call[0] for call in client.calls],
            ["gemini", "gpt-edit", "gemini", "gpt-edit"],
        )
```

- [ ] **Step 2: Run routing tests and verify RED**

Run:

```powershell
python -m unittest bridge.tests.test_image_routing -v
```

Expected: import fails because `bridge.image_routing` does not exist.

- [ ] **Step 3: Implement the minimal routing policy**

```python
# bridge/image_routing.py
from __future__ import annotations

import http.client
import urllib.error

from .client import LocalApiError
from .gemini_image import GeminiImageResultError

TRANSIENT_STATUSES = {408, 429, 500, 502, 503, 504}


def fallback_allowed(error: Exception) -> bool:
    if isinstance(error, LocalApiError):
        return error.status in TRANSIENT_STATUSES
    return isinstance(
        error,
        (
            TimeoutError,
            ConnectionError,
            http.client.RemoteDisconnected,
            urllib.error.URLError,
            GeminiImageResultError,
        ),
    )


def render_image(client, images, prompt, ratio, fallback_model):
    try:
        return client.gemini_image(images, prompt, ratio)
    except Exception as primary_error:
        if not fallback_allowed(primary_error):
            raise
        if images:
            return client.edit_images(images, prompt, fallback_model, ratio)
        return client.generate(prompt, fallback_model, ratio)
```

- [ ] **Step 4: Run routing tests and verify GREEN**

Run:

```powershell
python -m unittest bridge.tests.test_image_routing -v
```

Expected: 6 tests pass.

- [ ] **Step 5: Commit the routing policy**

```powershell
git add bridge/image_routing.py bridge/tests/test_image_routing.py
git commit -m "feat: add Gemini-first GPT fallback routing"
```

### Task 3: Route all bridge image steps through the policy

**Files:**
- Modify: `bridge/runner.py`
- Modify: `bridge/tests/test_task6.py`
- Modify: `bridge/tests/test_task6_quality.py`

- [ ] **Step 1: Change runner expectations before production code**

Update fake clients to expose `gemini_image`, then make the main variant test expect Gemini for all three task types:

```python
def gemini_image(self, images, prompt, ratio):
    self.calls.append(("gemini_image", images, prompt, ratio))
    if self.error:
        raise self.error
    return b"gemini"
```

Expected calls:

```python
[
    ("gemini_image", [], "p", "square"),
    ("complete", "g", b"gemini"),
]
```

```python
[
    ("download", "b"),
    ("download", "a"),
    ("gemini_image", [b"B", b"A"], "p", "source"),
    ("complete", "r", b"gemini"),
]
```

```python
[
    ("download", "product"),
    ("download", "scene"),
    ("gemini_image", [b"P", b"S"], REPLACE_PROMPT, "source"),
    ("complete", "s", b"gemini"),
]
```

Add a regression test proving an old GPT job also begins with Gemini:

```python
def test_old_gpt_job_retry_still_starts_with_gemini(self):
    client = FakeClient()
    process_step(
        client,
        {
            "id": "old",
            "taskType": "image_generation",
            "prompt": "p",
            "model": "gpt-image-2",
            "ratio": "square",
        },
        "gpt-image-2",
    )
    self.assertEqual(client.calls[0][0], "gemini_image")
```

- [ ] **Step 2: Run focused runner tests and verify RED**

Run:

```powershell
python -m unittest bridge.tests.test_task6 bridge.tests.test_task6_quality -v
```

Expected: failures show the runner still calls `generate`, `edit_images`, or `edit` first.

- [ ] **Step 3: Replace direct model calls with `render_image`**

Import:

```python
from .image_routing import render_image
```

Use this for prompt generation:

```python
result = render_image(
    client,
    [],
    context_prompt(step.get("messages"), step["prompt"]),
    step["ratio"],
    sofa_model,
)
```

Use this for reference editing:

```python
result = render_image(
    client,
    references,
    context_prompt(step.get("messages"), step["prompt"]),
    step["ratio"],
    sofa_model,
)
```

Use this for sofa replacement and angle steps:

```python
result = render_image(
    client,
    [product, *supports, reference],
    prompt,
    "source",
    sofa_model,
)
```

Do not persist fallback state outside the current `render_image` call. Keep the existing `process_step` completion, failure reporting, lease renewal, scheduler, and concurrency controller unchanged.

- [ ] **Step 4: Run focused runner tests and verify GREEN**

Run:

```powershell
python -m unittest bridge.tests.test_task6 bridge.tests.test_task6_quality -v
```

Expected: all focused runner tests pass.

- [ ] **Step 5: Run the entire bridge suite**

Run:

```powershell
python -m unittest discover -s bridge/tests -v
```

Expected: all bridge tests pass with no failures or errors.

- [ ] **Step 6: Commit runner integration**

```powershell
git add bridge/runner.py bridge/tests/test_task6.py bridge/tests/test_task6_quality.py
git commit -m "feat: route bridge steps through Gemini first"
```

### Task 4: Make Gemini the fixed website primary

**Files:**
- Create: `src/web/workbench/image-model-policy.ts`
- Modify: `src/web/workbench/UploadWorkspace.tsx`
- Modify: `src/web/workbench/UploadWorkspace.test.tsx`
- Modify: `src/web/components/ImageStudio.tsx`
- Modify: `src/web/components/ImageStudio.test.tsx`

- [ ] **Step 1: Write failing website policy tests**

Create:

```ts
// src/web/workbench/image-model-policy.ts is intentionally absent for RED.
// Add these imports/tests to UploadWorkspace.test.tsx.
```

Change the test API models to:

```ts
listImageModels: vi.fn().mockResolvedValue([
  "gpt-image-2",
  "gemini-3.1-flash-image",
])
```

Add:

```tsx
it("submits Gemini as the fixed primary without offering GPT selection", async () => {
  render(<UploadWorkspace api={api() as never} onOpenTask={vi.fn()} />);
  expect(await screen.findByText("Gemini 主通道")).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "gpt-image-2" })).not.toBeInTheDocument();
});

it("blocks new work when the Gemini primary is missing", async () => {
  const client = api();
  client.listImageModels.mockResolvedValue(["gpt-image-2"]);
  render(<UploadWorkspace api={client as never} onOpenTask={vi.fn()} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Gemini 图片通道未连接");
});
```

Update `ImageStudio.test.tsx` to expect `gemini-3.1-flash-image` after model loading instead of `gpt-image-2`.

- [ ] **Step 2: Run focused web tests and verify RED**

Run:

```powershell
npm test -- --run src/web/workbench/UploadWorkspace.test.tsx src/web/components/ImageStudio.test.tsx
```

Expected: tests fail because the page still renders the model selector and prefers GPT.

- [ ] **Step 3: Add the shared primary-model policy**

```ts
// src/web/workbench/image-model-policy.ts
export const PRIMARY_IMAGE_MODEL = "gemini-3.1-flash-image";

export function hasPrimaryImageModel(models: string[]): boolean {
  return models.includes(PRIMARY_IMAGE_MODEL);
}
```

In `UploadWorkspace.tsx`, import the policy, replace the `<select>` with a fixed status:

```tsx
<div className="model-field" aria-label="图片模型">
  <span>图片模型</span>
  <strong>Gemini 主通道</strong>
  <small>GPT 自动备用</small>
</div>
```

When model discovery succeeds:

```ts
setModels(next);
if (hasPrimaryImageModel(next)) {
  setModel(PRIMARY_IMAGE_MODEL);
} else {
  setModel("");
  setError("Gemini 图片通道未连接，请检查本地生图桥接服务");
}
```

In `ImageStudio.tsx`, replace the GPT preference:

```ts
setDraft((current) => ({
  ...current,
  model: next.includes(PRIMARY_IMAGE_MODEL)
    ? PRIMARY_IMAGE_MODEL
    : "",
}));
```

- [ ] **Step 4: Run focused web tests and verify GREEN**

Run:

```powershell
npm test -- --run src/web/workbench/UploadWorkspace.test.tsx src/web/components/ImageStudio.test.tsx
```

Expected: focused tests pass.

- [ ] **Step 5: Run all web checks**

Run:

```powershell
npm test -- --run
npm run typecheck
npm run build
```

Expected: Vitest reports zero failed tests; typecheck and build exit 0.

- [ ] **Step 6: Commit the web policy**

```powershell
git add src/web/workbench/image-model-policy.ts src/web/workbench/UploadWorkspace.tsx src/web/workbench/UploadWorkspace.test.tsx src/web/components/ImageStudio.tsx src/web/components/ImageStudio.test.tsx
git commit -m "feat: make Gemini the default image channel"
```

### Task 5: Operations, live verification, and production rollout

**Files:**
- Modify: `docs/operations/adaptive-image-bridge.md`

- [ ] **Step 1: Document the runtime policy**

Add:

```markdown
## Gemini primary image routing

- Primary model: `gemini-3.1-flash-image`
- Per-step fallback: `CLI_PROXY_IMAGE_MODEL` (production: `gpt-image-2`)
- Eligible fallback errors: timeout, connection close, HTTP 408/429/500/502/503/504, or an invalid Gemini image response.
- Input, authentication, permission, and local save errors do not trigger GPT.
- Every step starts with Gemini even when the previous step used GPT.

Verify CLIProxyAPI before starting the bridge:

1. `/v1/models` contains `gemini-3.1-flash-image` and `gpt-image-2`.
2. The Antigravity OAuth file exists under `D:\cliproxy\auths`.
3. `CLI_PROXY_IMAGE_MODEL=gpt-image-2`.
```

- [ ] **Step 2: Run the full pre-deployment verification**

Run:

```powershell
python -m unittest discover -s bridge/tests -v
npm test -- --run
npm run typecheck
npm run build
git diff --check
```

Expected: every command exits 0 and all tests report zero failures.

- [ ] **Step 3: Restart only the feature bridge**

Stop the current feature runner and its PowerShell wrapper by exact PID after re-querying:

```powershell
Get-CimInstance Win32_Process |
  Where-Object {
    $_.Name -eq "python.exe" -and
    $_.CommandLine -match "\-m\s+bridge\.runner"
  } |
  Select-Object ProcessId, ParentProcessId, CommandLine
```

Restart from the feature worktree with:

```powershell
$env:CHANGYI_BRIDGE_MAX_WORKERS = "1"
$env:CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS = "1800"
$env:CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY = "true"
$env:HTTP_PROXY = "http://127.0.0.1:6789"
$env:HTTPS_PROXY = "http://127.0.0.1:6789"
$env:NO_PROXY = "127.0.0.1,localhost,app.changyicn.com"
python -u -m bridge.runner
```

Expected: one feature runner exists and heartbeat reports Gemini in `models_json`.

- [ ] **Step 4: Run one live reference-image regression**

Use the already downloaded non-destructive benchmark inputs:

- `C:\Users\Administrator\Documents\Codex\2026-07-16\files-mentioned-by-the-user-md\work\gemini-ab-test-20260728\main.png`
- `C:\Users\Administrator\Documents\Codex\2026-07-16\files-mentioned-by-the-user-md\work\gemini-ab-test-20260728\scene.png`

Call `render_image` once and save to a new timestamped file. Expected:

- Gemini returns one PNG.
- Elapsed time is recorded.
- Output aspect ratio matches the scene within 1%.
- GPT is not called when Gemini succeeds.

- [ ] **Step 5: Deploy the Worker and static assets**

Run:

```powershell
npm run build
npx.cmd wrangler deploy
```

Expected: Wrangler returns a new production version for `https://app.changyicn.com/`.

- [ ] **Step 6: Verify production behavior**

Check:

```text
GET https://app.changyicn.com/api/image-models
```

Expected: authenticated response includes `gemini-3.1-flash-image`.

Create one new reference-edit task from the production page. Expected:

- Page labels Gemini as the primary channel and GPT as automatic fallback.
- Task begins without manual model selection.
- Result appears in the result page and is downloadable.

- [ ] **Step 7: Retry old failed steps without touching successes**

For job `47ddbe1e-e2c2-4b3d-8773-e4462eab1a0a`, invoke the existing retry endpoint only for steps currently marked `failed` or `skipped`. Expected:

- Existing six successful steps remain unchanged.
- Retried steps start with Gemini.
- Any per-step Gemini transient failure receives one GPT attempt.

- [ ] **Step 8: Commit operations documentation**

```powershell
git add docs/operations/adaptive-image-bridge.md
git commit -m "docs: document Gemini primary operations"
```
