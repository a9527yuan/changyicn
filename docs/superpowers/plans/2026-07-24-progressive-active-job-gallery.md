# Progressive Active Job Gallery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the surviving 355-step sofa job render immediately and load successful images progressively with a four-request concurrency limit.

**Architecture:** Keep status polling and image transport separate. `SofaStudio` will convert every status response into lightweight scene/step metadata immediately, while a small framework-independent queue loads only visible previews. `ResultGallery` will observe result cards, request previews as they approach the viewport, and expose per-image retry without changing the cloud generation status.

**Tech Stack:** React, TypeScript, Vitest, Testing Library, IntersectionObserver, Cloudflare Workers/KV/D1, Wrangler.

---

## File Structure

- Create `src/web/lib/limited-task-queue.ts`: framework-independent keyed queue with a fixed concurrency limit and cancellation.
- Create `src/web/lib/limited-task-queue.test.ts`: deterministic concurrency, deduplication, and stop tests.
- Modify `src/web/components/ResultGallery.tsx`: add step IDs, preview state, one gallery-level `IntersectionObserver`, and single-image retry.
- Modify `src/web/components/ResultGallery.test.tsx`: verify visible-only loading, retry UI, and replacement filtering.
- Modify `src/web/components/SofaStudio.tsx`: remove Blob downloads from status polling, enqueue visible previews, merge preview state incrementally, and show progress.
- Modify `src/web/components/SofaStudio.test.tsx`: verify immediate metadata rendering, four-way loading, incremental updates, and refresh recovery.
- Modify `src/web/styles.css`: style placeholders, preview loading/error states, retry controls, and the task progress summary.

### Task 1: Add a keyed four-way task queue

**Files:**
- Create: `src/web/lib/limited-task-queue.ts`
- Create: `src/web/lib/limited-task-queue.test.ts`

- [ ] **Step 1: Write the failing concurrency test**

Create `src/web/lib/limited-task-queue.test.ts` with:

```ts
import { describe, expect, it, vi } from "vitest";
import { createLimitedTaskQueue } from "./limited-task-queue";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
};

describe("createLimitedTaskQueue", () => {
  it("runs no more than four tasks at once", async () => {
    const controls = Array.from({ length: 6 }, () => deferred<number>());
    const starts: number[] = [];
    const queue = createLimitedTaskQueue(4);

    controls.forEach((control, index) => queue.enqueue({
      key: `step-${index}`,
      run: () => {
        starts.push(index);
        return control.promise;
      },
      onSuccess: vi.fn(),
      onError: vi.fn(),
    }));

    expect(starts).toEqual([0, 1, 2, 3]);
    controls[0].resolve(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(starts).toEqual([0, 1, 2, 3, 4]);
  });
});
```

- [ ] **Step 2: Run the new test and verify the red state**

Run:

```powershell
npx vitest run src/web/lib/limited-task-queue.test.ts
```

Expected: FAIL because `./limited-task-queue` does not exist.

- [ ] **Step 3: Implement the minimal keyed queue**

Create `src/web/lib/limited-task-queue.ts`:

```ts
export type QueuedTask<T> = {
  key: string;
  run: () => Promise<T>;
  onSuccess: (value: T) => void;
  onError: (error: unknown) => void;
};

export type LimitedTaskQueue = {
  enqueue<T>(task: QueuedTask<T>): boolean;
  stop(): void;
};

export function createLimitedTaskQueue(limit = 4): LimitedTaskQueue {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("Queue limit must be a positive integer");
  }

  let active = 0;
  let stopped = false;
  const keys = new Set<string>();
  const pending: Array<QueuedTask<unknown>> = [];

  const drain = () => {
    while (!stopped && active < limit && pending.length) {
      const task = pending.shift()!;
      active += 1;
      void task.run().then(
        (value) => {
          if (!stopped) task.onSuccess(value);
        },
        (error) => {
          if (!stopped) task.onError(error);
        },
      ).finally(() => {
        active -= 1;
        keys.delete(task.key);
        drain();
      });
    }
  };

  return {
    enqueue<T>(task: QueuedTask<T>) {
      if (stopped || keys.has(task.key)) return false;
      keys.add(task.key);
      pending.push(task as QueuedTask<unknown>);
      drain();
      return true;
    },
    stop() {
      stopped = true;
      pending.length = 0;
      keys.clear();
    },
  };
}
```

- [ ] **Step 4: Add deduplication, retry-after-failure, and stop tests**

Append tests that:

```ts
it("deduplicates queued and active keys", () => {
  const control = deferred<void>();
  const run = vi.fn(() => control.promise);
  const queue = createLimitedTaskQueue(1);
  expect(queue.enqueue({ key: "same", run, onSuccess: vi.fn(), onError: vi.fn() })).toBe(true);
  expect(queue.enqueue({ key: "same", run, onSuccess: vi.fn(), onError: vi.fn() })).toBe(false);
  expect(run).toHaveBeenCalledTimes(1);
});

it("allows an explicit retry after a failed task settles", async () => {
  const first = deferred<void>();
  const queue = createLimitedTaskQueue(1);
  queue.enqueue({ key: "retry", run: () => first.promise, onSuccess: vi.fn(), onError: vi.fn() });
  first.reject(new Error("network"));
  await Promise.resolve();
  await Promise.resolve();
  expect(queue.enqueue({ key: "retry", run: async () => undefined, onSuccess: vi.fn(), onError: vi.fn() })).toBe(true);
});

it("does not deliver callbacks after stop", async () => {
  const control = deferred<void>();
  const onSuccess = vi.fn();
  const queue = createLimitedTaskQueue(1);
  queue.enqueue({ key: "late", run: () => control.promise, onSuccess, onError: vi.fn() });
  queue.stop();
  control.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(onSuccess).not.toHaveBeenCalled();
});
```

- [ ] **Step 5: Run the queue tests**

Run:

```powershell
npx vitest run src/web/lib/limited-task-queue.test.ts
```

Expected: 4 tests PASS.

- [ ] **Step 6: Commit the queue unit**

Run if Git is available:

```powershell
git add src/web/lib/limited-task-queue.ts src/web/lib/limited-task-queue.test.ts
git commit -m "feat: add limited preview loading queue"
```

Current environment note: `git` was not available on `PATH` during planning. If it is still unavailable, record that fact and continue without fabricating a commit.

### Task 2: Make ResultGallery request only visible previews

**Files:**
- Modify: `src/web/components/ResultGallery.tsx`
- Modify: `src/web/components/ResultGallery.test.tsx`

- [ ] **Step 1: Write the failing visible-card test**

Extend the step type used by the gallery:

```ts
export type SofaResultStep = {
  id: string;
  kind: StepKind;
  label: string;
  status: StepStatus;
  downloadUrl?: string;
  previewUrl?: string;
  previewState?: "idle" | "loading" | "ready" | "error" | "expired";
  previewError?: string;
};
```

Add this test to `ResultGallery.test.tsx` before changing the component:

```ts
it("requests a successful preview only when its card becomes visible", () => {
  let callback!: IntersectionObserverCallback;
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(next: IntersectionObserverCallback) { callback = next; }
    observe = observe;
    disconnect = disconnect;
    unobserve = vi.fn();
    root = null;
    rootMargin = "";
    thresholds = [];
    takeRecords = () => [];
  });
  const onPreviewVisible = vi.fn();
  const { container } = render(<ResultGallery
    groups={[{ sceneName: "客厅.png", steps: [
      { id: "step-front", kind: "front", label: "正面", status: "succeeded", previewState: "idle" },
    ] }]}
    keepReplacement
    onPreviewVisible={onPreviewVisible}
  />);
  const card = container.querySelector<HTMLElement>('[data-step-id="step-front"]')!;
  expect(onPreviewVisible).not.toHaveBeenCalled();
  callback([{ target: card, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
  expect(onPreviewVisible).toHaveBeenCalledWith("step-front");
});
```

- [ ] **Step 2: Run the gallery test and verify the red state**

Run:

```powershell
npx vitest run src/web/components/ResultGallery.test.tsx
```

Expected: FAIL because the gallery has no `id` field, `data-step-id`, or `onPreviewVisible` prop.

- [ ] **Step 3: Add a single gallery-level observer**

Update the imports:

```ts
import { useEffect, useRef } from "react";
```

Extend `Props`:

```ts
type Props = {
  groups?: SofaResultGroup[];
  keepReplacement: boolean;
  loading?: boolean;
  onDownloadGroup?: (group: SofaResultGroup) => void;
  onPreviewVisible?: (stepId: string) => void;
  onRetryPreview?: (stepId: string) => void;
};
```

Inside `ResultGallery`, add:

```ts
const galleryRef = useRef<HTMLDivElement>(null);

useEffect(() => {
  if (!onPreviewVisible || typeof IntersectionObserver === "undefined") return;
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const stepId = (entry.target as HTMLElement).dataset.stepId;
      if (stepId) onPreviewVisible(stepId);
    }
  }, { rootMargin: "100% 0px" });
  galleryRef.current?.querySelectorAll<HTMLElement>("[data-step-id]").forEach((node) => observer.observe(node));
  return () => observer.disconnect();
}, [groups, keepReplacement, onPreviewVisible]);
```

Attach `ref={galleryRef}` to `.result-gallery` and `data-step-id={step.id}` to each result `<li>`.

- [ ] **Step 4: Render explicit preview states and retry**

Replace the image area content with:

```tsx
<div className="result-preview">
  {step.previewUrl && <img src={step.previewUrl} alt={`${group.sceneName} ${step.label}`} loading="lazy" decoding="async" />}
  {!step.previewUrl && step.status === "succeeded" && step.previewState === "loading" && <span className="preview-state">正在加载预览…</span>}
  {!step.previewUrl && step.status === "succeeded" && step.previewState === "error" && <span className="preview-state preview-state--error">
    {step.previewError ?? "预览加载失败"}
    <button type="button" onClick={() => onRetryPreview?.(step.id)}>重新加载</button>
  </span>}
  {!step.previewUrl && step.status === "succeeded" && step.previewState === "expired" && <span className="preview-state preview-state--expired">图片已过期</span>}
  {!step.previewUrl && step.status === "succeeded" && (!step.previewState || step.previewState === "idle") && <span className="preview-state">等待进入可见区域</span>}
  <b>{step.label}</b>
  <small>{step.status}</small>
</div>
```

- [ ] **Step 5: Add retry and hidden-replacement tests**

Add:

```ts
it("retries only the failed preview", () => {
  const onRetryPreview = vi.fn();
  render(<ResultGallery groups={[{ sceneName: "客厅.png", steps: [
    { id: "step-front", kind: "front", label: "正面", status: "succeeded", previewState: "error", previewError: "读取失败" },
  ] }]} keepReplacement onRetryPreview={onRetryPreview} />);
  fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
  expect(onRetryPreview).toHaveBeenCalledWith("step-front");
});

it("does not observe a hidden replacement card", () => {
  const observe = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(_callback: IntersectionObserverCallback) {}
    observe = observe;
    disconnect = vi.fn();
    unobserve = vi.fn();
    root = null;
    rootMargin = "";
    thresholds = [];
    takeRecords = () => [];
  });
  render(<ResultGallery groups={[{ sceneName: "客厅.png", steps: [
    { id: "step-replace", kind: "replace", label: "替换基础图", status: "succeeded", previewState: "idle" },
  ] }]} keepReplacement={false} onPreviewVisible={vi.fn()} />);
  expect(observe).not.toHaveBeenCalled();
});
```

Use `afterEach(() => { cleanup(); vi.unstubAllGlobals(); });`.

- [ ] **Step 6: Run the gallery tests**

Run:

```powershell
npx vitest run src/web/components/ResultGallery.test.tsx
```

Expected: all ResultGallery tests PASS.

- [ ] **Step 7: Commit the visible gallery unit**

Run if Git is available:

```powershell
git add src/web/components/ResultGallery.tsx src/web/components/ResultGallery.test.tsx
git commit -m "feat: lazy load visible result previews"
```

### Task 3: Separate job polling from preview downloads

**Files:**
- Modify: `src/web/components/SofaStudio.tsx`
- Modify: `src/web/components/SofaStudio.test.tsx`

- [ ] **Step 1: Replace the old eager-download test with an immediate-render red test**

Add a deferred preview request and assert that metadata appears before it resolves:

```ts
it("renders successful step metadata before its preview download resolves", async () => {
  let resolvePreview!: (blob: Blob) => void;
  const fetchResult = vi.fn(() => new Promise<Blob>((resolve) => { resolvePreview = resolve; }));
  const status = vi.fn().mockResolvedValue({
    job: { status: "running" },
    steps: [{ id: "step-front", kind: "front", status: "succeeded", source_name: "客厅.png" }],
  });
  const api = {
    createJob: vi.fn(),
    upload: vi.fn(),
    confirm: vi.fn(),
    listResults: vi.fn().mockResolvedValue([{
      id: "job-355", taskType: "sofa_pipeline", createdAt: "2026-07-24T01:00:00.000Z",
      expiresAt: "2026-07-25T01:00:00.000Z", expired: false, status: "running", outputs: [],
    }]),
    status,
    fetchResult,
  };
  render(<SofaStudio apiFactory={() => api} initialCode="owner" />);
  await waitFor(() => expect(screen.getByRole("group", { name: "客厅.png" })).toBeInTheDocument());
  expect(screen.queryByText("正在读取任务结果…")).not.toBeInTheDocument();
  expect(fetchResult).not.toHaveBeenCalled();
  resolvePreview(new Blob(["png"], { type: "image/png" }));
});
```

- [ ] **Step 2: Run the focused test and verify the red state**

Run:

```powershell
npx vitest run src/web/components/SofaStudio.test.tsx -t "renders successful step metadata"
```

Expected: FAIL because current polling awaits `fetchResult` for every succeeded step.

- [ ] **Step 3: Introduce stable preview maps and a queue**

Add imports:

```ts
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createLimitedTaskQueue } from "../lib/limited-task-queue";
```

Add refs:

```ts
const previewStates = useRef(new Map<string, { state: "idle" | "loading" | "ready" | "error" | "expired"; error?: string }>());
const previewQueue = useRef(createLimitedTaskQueue(4));
const activeApi = useRef<PipelineApiClient | null>(null);
```

When `jobId`, `accessCode`, or `apiFactory` changes:

```ts
useEffect(() => {
  previewQueue.current.stop();
  previewQueue.current = createLimitedTaskQueue(4);
  activeApi.current = jobId ? apiFactory(accessCode) : null;
  return () => previewQueue.current.stop();
}, [jobId, accessCode, apiFactory]);
```

- [ ] **Step 4: Make the poll request metadata-only**

Replace the `for` loop that awaits `api.fetchResult` with synchronous grouping:

```ts
for (const step of raw.steps ?? []) {
  const sceneName = step.source_name ?? step.group_name ?? "未命名场景";
  if (!groups.has(sceneName)) groups.set(sceneName, { sceneName, steps: [] });
  const preview = previewStates.current.get(step.id) ?? { state: "idle" as const };
  const downloadUrl = resultUrls.current.get(step.id);
  groups.get(sceneName)!.steps.push({
    id: step.id,
    kind: step.kind,
    label: labels[step.kind],
    status: step.status,
    downloadUrl,
    previewUrl: downloadUrl,
    previewState: downloadUrl ? "ready" : preview.state,
    previewError: preview.error,
  });
  signatureSteps.push([sceneName, step.id, step.kind, step.status]);
}
```

Call `setOwnedLoading(false)` immediately after the first metadata response. Do not mark a cloud step `failed` when `fetchResult` fails.

- [ ] **Step 5: Add a functional group updater**

Add:

```ts
const patchPreview = useCallback((stepId: string, patch: Partial<SofaResultStep>) => {
  setOwnedGroups((current) => current.map((group) => ({
    ...group,
    steps: group.steps.map((step) => step.id === stepId ? { ...step, ...patch } : step),
  })));
}, []);
```

Import `SofaResultStep` from `ResultGallery`.

- [ ] **Step 6: Load one visible preview through the queue**

Add:

```ts
const loadPreview = useCallback((stepId: string) => {
  if (!jobId || resultUrls.current.has(stepId)) return;
  const api = activeApi.current;
  if (!api?.fetchResult) return;
  previewStates.current.set(stepId, { state: "loading" });
  patchPreview(stepId, { previewState: "loading", previewError: undefined });
  previewQueue.current.enqueue({
    key: stepId,
    run: () => api.fetchResult!(jobId, stepId),
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      resultUrls.current.set(stepId, url);
      previewStates.current.set(stepId, { state: "ready" });
      patchPreview(stepId, { previewState: "ready", previewUrl: url, downloadUrl: url, previewError: undefined });
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : "预览加载失败";
      const expired = message.includes("过期");
      previewStates.current.set(stepId, { state: expired ? "expired" : "error", error: message });
      patchPreview(stepId, { previewState: expired ? "expired" : "error", previewError: message });
    },
  });
}, [jobId, patchPreview]);
```

Pass to the gallery:

```tsx
<ResultGallery
  groups={resultGroups ?? ownedGroups}
  keepReplacement={keepReplacement}
  loading={resultsLoading ?? ownedLoading}
  onPreviewVisible={loadPreview}
  onRetryPreview={loadPreview}
/>
```

- [ ] **Step 7: Add a four-way integration test**

Use six succeeded visible steps and deferred `fetchResult` promises. Trigger all six observer entries, then assert:

```ts
expect(fetchResult).toHaveBeenCalledTimes(4);
controls[0].resolve(new Blob(["0"], { type: "image/png" }));
await waitFor(() => expect(fetchResult).toHaveBeenCalledTimes(5));
```

The test must use unique step IDs and must not resolve all promises before checking the concurrency boundary.

- [ ] **Step 8: Update the late-unmount test**

The existing late-result test must first trigger the card's observer callback. After unmount, resolve the Blob and assert that no late Blob URL is attached. The queue `stop()` callback suppression and component cleanup must keep this test passing.

- [ ] **Step 9: Run SofaStudio tests**

Run:

```powershell
npx vitest run src/web/components/SofaStudio.test.tsx
```

Expected: all SofaStudio tests PASS.

- [ ] **Step 10: Commit the polling separation**

Run if Git is available:

```powershell
git add src/web/components/SofaStudio.tsx src/web/components/SofaStudio.test.tsx
git commit -m "fix: render active job before preview downloads"
```

### Task 4: Show the 355-step progress immediately

**Files:**
- Modify: `src/web/components/SofaStudio.tsx`
- Modify: `src/web/components/SofaStudio.test.tsx`
- Modify: `src/web/styles.css`

- [ ] **Step 1: Write a failing progress-summary test**

Add:

```ts
it("shows total, succeeded, active, and pending counts for the restored job", async () => {
  const api = {
    createJob: vi.fn(), upload: vi.fn(), confirm: vi.fn(),
    listResults: vi.fn().mockResolvedValue([{
      id: "job-355", taskType: "sofa_pipeline", createdAt: "2026-07-24T01:00:00.000Z",
      expiresAt: "2026-07-25T01:00:00.000Z", expired: false, status: "running", outputs: [],
    }]),
    status: vi.fn().mockResolvedValue({
      job: { status: "running" },
      steps: [
        { id: "a", kind: "front", status: "succeeded", source_name: "1.png" },
        { id: "b", kind: "left45", status: "claimed", source_name: "1.png" },
        { id: "c", kind: "right45", status: "pending", source_name: "1.png" },
      ],
    }),
  };
  render(<SofaStudio apiFactory={() => api} initialCode="owner" />);
  await waitFor(() => expect(screen.getByTestId("active-job-progress")).toHaveTextContent("成功 1 / 3"));
  expect(screen.getByTestId("active-job-progress")).toHaveTextContent("处理中 1");
  expect(screen.getByTestId("active-job-progress")).toHaveTextContent("等待 1");
});
```

- [ ] **Step 2: Run the focused test and verify failure**

Run:

```powershell
npx vitest run src/web/components/SofaStudio.test.tsx -t "shows total, succeeded"
```

Expected: FAIL because `active-job-progress` does not exist.

- [ ] **Step 3: Derive counts from grouped metadata**

Add:

```ts
const activeProgress = useMemo(() => {
  const steps = ownedGroups.flatMap((group) => group.steps);
  return {
    total: steps.length,
    succeeded: steps.filter((step) => step.status === "succeeded").length,
    claimed: steps.filter((step) => step.status === "claimed").length,
    pending: steps.filter((step) => step.status === "pending").length,
    failed: steps.filter((step) => step.status === "failed").length,
  };
}, [ownedGroups]);
```

Extend `.job-banner`:

```tsx
<div data-testid="active-job-progress" className="active-job-progress">
  <strong>成功 {activeProgress.succeeded} / {activeProgress.total}</strong>
  <span>处理中 {activeProgress.claimed}</span>
  <span>等待 {activeProgress.pending}</span>
  <span>失败 {activeProgress.failed}</span>
</div>
```

- [ ] **Step 4: Style progressive states**

Append focused styles to `src/web/styles.css`:

```css
.active-job-progress {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  align-items: center;
}

.active-job-progress span,
.active-job-progress strong {
  font-size: 13px;
}

.result-preview {
  min-height: 180px;
  display: grid;
  place-items: center;
  position: relative;
  overflow: hidden;
  border-radius: 12px;
  background: #f2f0ea;
}

.result-preview img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.preview-state {
  display: grid;
  gap: 8px;
  place-items: center;
  color: #6f756f;
  font-size: 12px;
  text-align: center;
}

.preview-state--error {
  color: #9c3f3f;
}

.preview-state button {
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 5px 10px;
  background: transparent;
  color: inherit;
}
```

- [ ] **Step 5: Run component tests**

Run:

```powershell
npx vitest run src/web/components/SofaStudio.test.tsx src/web/components/ResultGallery.test.tsx
```

Expected: both test files PASS.

- [ ] **Step 6: Commit the progress UI**

Run if Git is available:

```powershell
git add src/web/components/SofaStudio.tsx src/web/components/SofaStudio.test.tsx src/web/styles.css
git commit -m "feat: show active sofa job progress"
```

### Task 5: Full regression verification

**Files:**
- Verify: all project source and tests

- [ ] **Step 1: Run the complete test suite**

Run:

```powershell
npm run test
```

Expected: all test files PASS with zero failures.

- [ ] **Step 2: Run TypeScript checking**

Run:

```powershell
npm run typecheck
```

Expected: exit code 0 and no TypeScript diagnostics.

- [ ] **Step 3: Build production assets**

Run:

```powershell
npm run build
```

Expected: exit code 0 and fresh files under `dist/`.

- [ ] **Step 4: Recheck the protected production task before deployment**

Run:

```powershell
npx wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT jobs.id,jobs.status,COUNT(steps.id) AS total_steps,SUM(CASE WHEN steps.status='succeeded' THEN 1 ELSE 0 END) AS succeeded FROM jobs LEFT JOIN steps ON steps.job_id=jobs.id GROUP BY jobs.id;" --json
```

Expected: exactly one job, ID `d2785fc6-0c57-4cb5-a88c-36f923678515`, `total_steps` 355.

### Task 6: Deploy and production-check

**Files:**
- Deploy: built Worker and static assets

- [ ] **Step 1: Deploy the verified build**

Run:

```powershell
npx wrangler deploy
```

Expected: deployment succeeds for `app.changyicn.com` and returns a new Worker version ID.

- [ ] **Step 2: Verify the production shell**

Run:

```powershell
$response = Invoke-WebRequest -Uri 'https://app.changyicn.com/' -UseBasicParsing
$response.StatusCode
$response.Content
```

Expected: HTTP 200 and HTML referencing the newly built asset names.

- [ ] **Step 3: Verify the protected task is still progressing**

Run the D1 query from Task 5 again.

Expected: the same 355-step job remains, its status is `running` or `completed`, and no other jobs exist.

- [ ] **Step 4: Browser acceptance check**

After administrator login:

1. Open “场景批量工作台”.
2. Confirm task ID begins `d2785fc6-0c`.
3. Confirm the progress summary appears before any preview completes.
4. Confirm first-screen successful previews load without waiting for all results.
5. Scroll downward and confirm newly visible previews load.
6. Confirm at most four result requests are simultaneously in flight.
7. Confirm a failed preview exposes only its own “重新加载” control.
8. Refresh and confirm the task is restored.

- [ ] **Step 5: Final commit if Git becomes available**

Run:

```powershell
git add src/web docs/superpowers
git commit -m "fix: progressively display active sofa results"
```

If Git remains unavailable, report that deployment was made from the verified local source tree without a commit.
