# Stable Result Download Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace fragile one-shot browser downloads with a persistent two-channel queue that retries transient failures, resumes after refresh, and degrades safely to sequential split ZIP files.

**Architecture:** Keep the existing protected result endpoint and result-page layout. Split download work into a pure retry/queue core, an IndexedDB persistence adapter, a file/ZIP sink, and one compact React status controller shared by the existing download entry points.

**Tech Stack:** TypeScript, React, IndexedDB, File System Access API, fflate, Vitest, Testing Library.

---

## File Structure

- Create `src/web/lib/download-queue.ts`: queue state machine, two-worker scheduling, retry classification and progress snapshots.
- Create `src/web/lib/download-queue.test.ts`: deterministic scheduler and retry tests with a fake clock/sink.
- Create `src/web/lib/download-store.ts`: IndexedDB metadata persistence without image payloads.
- Create `src/web/lib/download-store.test.ts`: persistence, restore and migration-safe tests.
- Modify `src/web/lib/stream-download.ts`: turn the current ZIP builder into file/ZIP sink utilities and safe split-ZIP fallback.
- Modify `src/web/lib/stream-download.test.ts`: validate direct writes, collision handling, sequential split ZIPs and failure manifests.
- Create `src/web/workbench/DownloadStatus.tsx`: compact progress and pause/resume/cancel/retry controls.
- Create `src/web/workbench/DownloadStatus.test.tsx`: UI state and action tests.
- Modify `src/web/workbench/TaskResultGallery.tsx`: route current-task download through the shared controller.
- Modify `src/web/workbench/ResultLibrary.tsx`: route single/current/multi-task actions through the same controller without changing layout.
- Modify `src/web/workbench/workbench.css`: style only the compact download status block.

### Task 1: Retry classification and two-channel queue

**Files:**
- Create: `src/web/lib/download-queue.ts`
- Create: `src/web/lib/download-queue.test.ts`

- [ ] **Step 1: Write failing retry and concurrency tests**

```ts
it("never exceeds two active downloads and keeps processing after one item fails", async () => {
  let active = 0, peak = 0;
  const fetch = vi.fn(async (item: DownloadQueueItem) => {
    active += 1; peak = Math.max(peak, active);
    await Promise.resolve(); active -= 1;
    if (item.stepId === "bad") throw new DownloadHttpError(410, "expired");
    return new Blob([item.stepId]);
  });
  const queue = createDownloadQueue({ concurrency: 2, fetch, write: vi.fn() });
  await queue.start(items("a", "bad", "c", "d"));
  expect(peak).toBe(2);
  expect(queue.snapshot()).toMatchObject({ succeeded: 3, failed: 1 });
});

it.each([429, 500, 502, 503])("retries HTTP %s with 2s, 5s and 10s delays", async (status) => {
  const sleep = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.fn()
    .mockRejectedValueOnce(new DownloadHttpError(status, "temporary"))
    .mockRejectedValueOnce(new TypeError("network interrupted"))
    .mockResolvedValue(new Blob(["ok"]));
  const queue = createDownloadQueue({ concurrency: 2, fetch, write: vi.fn(), sleep });
  await queue.start(items("a"));
  expect(sleep).toHaveBeenNthCalledWith(1, 2_000, expect.any(AbortSignal));
  expect(sleep).toHaveBeenNthCalledWith(2, 5_000, expect.any(AbortSignal));
});

it.each([404, 410])("does not retry permanent HTTP %s", async (status) => {
  const fetch = vi.fn().mockRejectedValue(new DownloadHttpError(status, "gone"));
  const queue = createDownloadQueue({ concurrency: 2, fetch, write: vi.fn(), sleep: vi.fn() });
  await queue.start(items("a"));
  expect(fetch).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- src/web/lib/download-queue.test.ts`

Expected: FAIL because `download-queue.ts` and its exports do not exist.

- [ ] **Step 3: Implement the minimal queue core**

```ts
export type DownloadItemState = "pending" | "running" | "succeeded" | "failed" | "cancelled";
export type DownloadQueueItem = DownloadOutput & { id: string; groupName: string; attempts: number; state: DownloadItemState; error?: string };
export class DownloadHttpError extends Error { constructor(readonly status: number, message: string) { super(message); } }
const RETRY_DELAYS = [2_000, 5_000, 10_000] as const;
export const retryableDownloadError = (error: unknown) =>
  error instanceof TypeError || (error instanceof DownloadHttpError && (error.status === 429 || error.status >= 500));
```

Implement `createDownloadQueue()` with exactly two worker loops, an `AbortController`, pause gates, per-item retry, progress subscription, `cancel()`, `pause()`, `resume()` and `retryFailed()`. Workers must catch per-item errors and continue with the next item.

- [ ] **Step 4: Run the focused tests**

Run: `npm test -- src/web/lib/download-queue.test.ts`

Expected: PASS; peak concurrency equals 2 and permanent errors run once.

- [ ] **Step 5: Commit**

```bash
git add src/web/lib/download-queue.ts src/web/lib/download-queue.test.ts
git commit -m "feat: add resilient result download queue"
```

### Task 2: Persist queue metadata for refresh recovery

**Files:**
- Create: `src/web/lib/download-store.ts`
- Create: `src/web/lib/download-store.test.ts`

- [ ] **Step 1: Write failing persistence tests**

```ts
it("restores unfinished metadata but never persists blobs", async () => {
  const store = createDownloadStore(openFakeDatabase());
  await store.saveBatch({ id: "batch-1", createdAt: 1, state: "running", items: [pendingItem("step-1")] });
  const restored = await store.loadRecoverable();
  expect(restored[0].items[0].stepId).toBe("step-1");
  expect(JSON.stringify(restored)).not.toContain("Blob");
});

it("normalizes running items to pending after a page reload", async () => {
  const store = createDownloadStore(openFakeDatabase());
  await store.saveBatch(batchWithState("running"));
  expect((await store.loadRecoverable())[0].items[0].state).toBe("pending");
});
```

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- src/web/lib/download-store.test.ts`

Expected: FAIL because the store module does not exist.

- [ ] **Step 3: Implement IndexedDB schema and adapter**

```ts
const DB_NAME = "changyi-downloads";
const DB_VERSION = 1;
const BATCH_STORE = "batches";
export type PersistedDownloadBatch = {
  id: string; name: string; createdAt: number; updatedAt: number;
  state: "waiting-permission" | "running" | "paused" | "completed" | "cancelled";
  items: DownloadQueueItem[];
};
```

Expose `saveBatch`, `loadRecoverable`, `removeBatch` and `pruneCompleted`. Store identifiers, names, attempts, states, errors and expected sizes only. On restore, convert `running` items to `pending` and batch state to `waiting-permission`.

- [ ] **Step 4: Run persistence tests**

Run: `npm test -- src/web/lib/download-store.test.ts`

Expected: PASS with no binary data in saved records.

- [ ] **Step 5: Commit**

```bash
git add src/web/lib/download-store.ts src/web/lib/download-store.test.ts
git commit -m "feat: persist result download progress"
```

### Task 3: Safe direct-file and split-ZIP sinks

**Files:**
- Modify: `src/web/lib/stream-download.ts`
- Modify: `src/web/lib/stream-download.test.ts`

- [ ] **Step 1: Add failing sink tests**

```ts
it("writes successful files immediately and suffixes a conflicting name", async () => {
  const directory = fakeDirectory({ "001.png": 10 });
  const sink = createDirectorySink(directory);
  await sink.write(item("001.png", 20), new Blob([new Uint8Array(20)]));
  expect(directory.createdNames).toContain("001 (2).png");
});

it("creates split ZIPs sequentially and includes a failure manifest", async () => {
  const saved: string[] = [];
  const sink = createZipFallbackSink({ maxArchiveBytes: 8, saveBlob: async (_blob, name) => saved.push(name) });
  await sink.write(success("a.png", 6));
  await sink.recordFailure(failure("b.png", "result expired"));
  await sink.write(success("c.png", 6));
  await sink.close();
  expect(saved).toEqual(["任务_第01包.zip", "任务_第02包.zip"]);
});
```

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- src/web/lib/stream-download.test.ts`

Expected: FAIL because directory and split-ZIP sink factories do not exist.

- [ ] **Step 3: Replace one-shot group building with sink interfaces**

```ts
export interface DownloadSink {
  write(item: DownloadQueueItem, blob: Blob): Promise<{ fileName: string; size: number }>;
  recordFailure(item: DownloadQueueItem): Promise<void>;
  close(): Promise<void>;
}
```

`createDirectorySink()` creates one task subdirectory and writes each Blob immediately. It compares existing size before skipping; mismatches call `uniqueName`. `createZipFallbackSink()` processes one task at a time, rolls over before the configured byte threshold, inserts `下载失败清单.txt`, saves one archive, releases its buffers, then starts the next archive. Keep `sanitizeWindowsFilename` as the shared naming primitive.

- [ ] **Step 4: Run stream-download tests**

Run: `npm test -- src/web/lib/stream-download.test.ts`

Expected: PASS; archives are sequential and conflicts never overwrite silently.

- [ ] **Step 5: Commit**

```bash
git add src/web/lib/stream-download.ts src/web/lib/stream-download.test.ts
git commit -m "feat: stream results to folders with safe zip fallback"
```

### Task 4: Compact download status and existing button integration

**Files:**
- Create: `src/web/workbench/DownloadStatus.tsx`
- Create: `src/web/workbench/DownloadStatus.test.tsx`
- Modify: `src/web/workbench/TaskResultGallery.tsx`
- Modify: `src/web/workbench/TaskResultGallery.test.tsx`
- Modify: `src/web/workbench/ResultLibrary.tsx`
- Modify: `src/web/workbench/ResultLibrary.test.tsx`
- Modify: `src/web/workbench/workbench.css`

- [ ] **Step 1: Write failing UI tests**

```tsx
it("shows progress and exposes pause, resume and retry-failed actions", async () => {
  const controller = fakeController({ total: 100, succeeded: 40, failed: 2, state: "running" });
  render(<DownloadStatus controller={controller} />);
  expect(screen.getByText("40 / 100")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "暂停下载" }));
  expect(controller.pause).toHaveBeenCalled();
  controller.emit({ state: "completed", total: 100, succeeded: 98, failed: 2 });
  await userEvent.click(screen.getByRole("button", { name: "只重试失败项" }));
  expect(controller.retryFailed).toHaveBeenCalled();
});
```

Add integration assertions that current-task and multi-task buttons submit the expected `DownloadGroup[]` to the controller instead of invoking `downloadResultGroups` directly.

- [ ] **Step 2: Run focused UI tests and verify failure**

Run: `npm test -- src/web/workbench/DownloadStatus.test.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/ResultLibrary.test.tsx`

Expected: FAIL because `DownloadStatus` and the controller integration do not exist.

- [ ] **Step 3: Implement the compact controller UI**

```tsx
export function DownloadStatus({ controller }: { controller: DownloadController }) {
  const snapshot = useDownloadSnapshot(controller);
  if (snapshot.state === "idle") return null;
  return <section className="download-status" aria-live="polite">
    <div><b>{snapshot.name}</b><span>{snapshot.succeeded} / {snapshot.total}</span></div>
    <progress max={Math.max(1, snapshot.total)} value={snapshot.succeeded + snapshot.failed} />
    <div className="download-status-actions">
      {snapshot.state === "running" && <button onClick={controller.pause}>暂停下载</button>}
      {snapshot.state === "paused" && <button onClick={controller.resume}>继续下载</button>}
      {snapshot.failed > 0 && <button onClick={controller.retryFailed}>只重试失败项</button>}
      <button onClick={controller.cancel}>取消下载</button>
    </div>
  </section>;
}
```

Create one controller at workbench scope and pass it into both existing result surfaces. Preserve current buttons, labels and layout; replace only their download handlers. On startup, load recoverable batches and display “继续下载” without automatically prompting for directory permission.

- [ ] **Step 4: Run focused UI tests**

Run: `npm test -- src/web/workbench/DownloadStatus.test.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/ResultLibrary.test.tsx`

Expected: PASS; existing controls now drive the shared queue.

- [ ] **Step 5: Commit**

```bash
git add src/web/workbench/DownloadStatus.tsx src/web/workbench/DownloadStatus.test.tsx src/web/workbench/TaskResultGallery.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/ResultLibrary.tsx src/web/workbench/ResultLibrary.test.tsx src/web/workbench/workbench.css
git commit -m "feat: add persistent result download controls"
```

### Task 5: Full regression and production verification

**Files:**
- Modify only files required by test failures directly caused by Tasks 1-4.

- [ ] **Step 1: Run all web tests**

Run: `npm test`

Expected: all Vitest suites pass. If a pre-existing unrelated failure appears, record it separately and do not alter unrelated behavior.

- [ ] **Step 2: Run typecheck and build**

Run: `npm run typecheck`

Expected: exit code 0.

Run: `npm run build`

Expected: exit code 0 and Vite emits the production bundle.

- [ ] **Step 3: Run a browser acceptance pass against the local build**

Verify one successful single download, a current-task folder download, a simulated transient failure that retries, pause/resume, and refresh recovery. Confirm no more than two result requests are active in the Network panel.

- [ ] **Step 4: Commit final verification adjustments**

```bash
git add src/web
git commit -m "test: verify stable result downloads"
```

- [ ] **Step 5: Request production publishing approval**

Do not deploy automatically. Report test/build evidence and ask for explicit permission before running the Cloudflare production publish command.
