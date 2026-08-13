# Batch Download Completion Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Edge batch downloads clearly distinguish image progress from file-save finalization, then report a visible success or save failure without changing existing canvas, keyboard navigation, or three-account concurrency.

**Architecture:** Keep `DownloadQueue` responsible for per-image progress and keep directory/ZIP sinks responsible for file output. Extend only the UI-facing download controller so an underlying queue `completed` event maps to `finalizing` until the queue wrapper's save/finalize promise actually resolves; map finalization rejection to `failed`. Render these states in the shared status panel and let the task gallery change its button only after the controller reaches a terminal UI state.

**Tech Stack:** React 18, TypeScript, Vitest, Testing Library, existing `DownloadQueue` and File System Access/ZIP sinks.

---

### Task 1: Separate item completion from save completion

**Files:**
- Modify: `src/web/lib/download-controller.ts`
- Modify: `src/web/lib/download-controller.test.ts`
- Modify: `src/web/workbench/DownloadStatus.tsx`

- [ ] **Step 1: Write the failing controller test**

Add a deferred queue completion test that publishes an underlying `completed` snapshot before its `start()` promise resolves:

```ts
it("stays finalizing after all items finish until saving resolves", async () => {
  let resolveSave!: (value: DownloadQueueSnapshot) => void;
  let listener!: (value: DownloadQueueSnapshot) => void;
  const completed = snapshot("completed");
  const queue = {
    getSnapshot: vi.fn(() => snapshot("idle")),
    subscribe: vi.fn((next: (value: DownloadQueueSnapshot) => void) => { listener = next; return vi.fn(); }),
    start: vi.fn(() => new Promise<DownloadQueueSnapshot>((resolve) => { resolveSave = resolve; })),
    pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(), retryFailed: vi.fn(),
  };
  const controller = createDownloadController({ name: "任务下载", createQueue: () => queue });

  const saving = controller.start([]);
  listener(completed);
  expect(controller.getSnapshot()).toMatchObject({ state: "finalizing", completed: 2 });
  resolveSave(completed);
  await saving;
  expect(controller.getSnapshot()).toMatchObject({ state: "completed" });
});
```

Add a save rejection test:

```ts
it("publishes failed and resolves cleanly when final saving rejects", async () => {
  const queue = {
    getSnapshot: () => snapshot("idle"),
    subscribe: vi.fn(() => vi.fn()),
    start: vi.fn().mockRejectedValue(new Error("disk failed")),
    pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(), retryFailed: vi.fn(),
  };
  const controller = createDownloadController({ name: "任务下载", createQueue: () => queue });

  await expect(controller.start([])).resolves.toBeUndefined();
  expect(controller.getSnapshot()).toMatchObject({ state: "failed" });
});
```

- [ ] **Step 2: Run the controller tests and verify RED**

Run:

```powershell
npm.cmd test -- --run src/web/lib/download-controller.test.ts
```

Expected: FAIL because `finalizing` and `failed` are not current `DownloadViewState` values and the controller publishes `completed` too early or rejects.

- [ ] **Step 3: Implement the controller state boundary**

Extend `DownloadViewState` in `src/web/workbench/DownloadStatus.tsx`:

```ts
export type DownloadViewState =
  | "idle"
  | "waiting-permission"
  | "running"
  | "paused"
  | "finalizing"
  | "completed"
  | "failed"
  | "cancelled";
```

In `createDownloadController`, publish queue snapshots through a helper that maps an early underlying `completed` event to `finalizing`. Wrap `start` and `retryFailed` with one `run` helper:

```ts
const publishQueue = (value: DownloadQueueSnapshot) =>
  publish(value, value.state === "completed" ? "finalizing" : value.state);

const run = async (operation: () => Promise<DownloadQueueSnapshot>) => {
  try {
    const value = await operation();
    publish(value, value.state);
  } catch {
    snapshot = { ...snapshot, state: "failed" };
    listeners.forEach((listener) => listener());
  }
};
```

Update `publish` to accept an optional view-state override, subscribe with `publishQueue`, implement `start` using `await run(() => queue!.start())`, and implement `retryFailed` using the same helper. Do not change `DownloadQueue` or any sink implementation.

- [ ] **Step 4: Run the controller tests and verify GREEN**

Run:

```powershell
npm.cmd test -- --run src/web/lib/download-controller.test.ts
```

Expected: all controller tests pass.

- [ ] **Step 5: Commit the controller boundary**

```powershell
git add -- src/web/lib/download-controller.ts src/web/lib/download-controller.test.ts src/web/workbench/DownloadStatus.tsx
git commit -m "fix: separate download saving from item progress"
```

### Task 2: Render finalizing, success, retry, and save failure feedback

**Files:**
- Modify: `src/web/workbench/DownloadStatus.tsx`
- Modify: `src/web/workbench/DownloadStatus.test.tsx`
- Modify: `src/web/workbench/TaskResultGallery.tsx`
- Modify: `src/web/workbench/TaskResultGallery.test.tsx`
- Modify: `src/web/workbench/workbench.css`

- [ ] **Step 1: Write failing shared status tests**

Extend the fake controller state union to include `finalizing` and `failed`, then add:

```tsx
it("distinguishes save finalization from completed saving", () => {
  const finalizing = fakeController("finalizing", { total: 45, completed: 45, succeeded: 45, failed: 0 });
  const view = render(<DownloadStatus controller={finalizing} />);
  expect(screen.getByText("正在完成保存…")).toBeInTheDocument();
  expect(screen.queryByText(/下载完成/)).not.toBeInTheDocument();

  view.rerender(<DownloadStatus controller={fakeController("completed", { total: 45, completed: 45, succeeded: 45, failed: 0 })} />);
  expect(screen.getByText("下载完成，45 张图片已保存到您选择的文件夹")).toHaveClass("is-success");
});

it("reports a save failure without pretending items failed", () => {
  render(<DownloadStatus controller={fakeController("failed", { total: 45, completed: 45, succeeded: 45, failed: 0 })} />);
  expect(screen.getByText("保存未完成，请重新下载")).toBeInTheDocument();
});
```

Update `fakeController` to accept metric overrides so these assertions use the real `45/45` reproduction.

- [ ] **Step 2: Write failing task-gallery tests**

Add a deferred `showDirectoryPicker`/`close` test or deferred `saveBlob` test that verifies the task button remains disabled and the status says `正在完成保存…` after all image fetches finish but before final saving resolves. After resolving, assert:

```ts
expect(await screen.findByText("下载完成，2 张图片已保存到您选择的文件夹")).toBeInTheDocument();
expect(screen.getByRole("button", { name: "再次下载 2 张" })).toBeEnabled();
```

Add a rejected final-save test that asserts:

```ts
expect(await screen.findByText("保存未完成，请重新下载")).toBeInTheDocument();
expect(screen.getByRole("button", { name: "打包下载 1 张" })).toBeEnabled();
```

- [ ] **Step 3: Run status and gallery tests and verify RED**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/DownloadStatus.test.tsx src/web/workbench/TaskResultGallery.test.tsx
```

Expected: FAIL because the finalizing/save-failure copy and repeat-download label are absent.

- [ ] **Step 4: Implement shared completion feedback**

In `DownloadStatus`, render mutually exclusive messages:

```tsx
{snapshot.state === "finalizing" ? <span role="status">正在完成保存…</span> : null}
{snapshot.state === "completed" && snapshot.failed === 0
  ? <span className="is-success" role="status">下载完成，{snapshot.succeeded} 张图片已保存到您选择的文件夹</span>
  : null}
{snapshot.state === "failed" ? <span className="is-error" role="alert">保存未完成，请重新下载</span> : null}
```

Keep the existing exact failed-item count and `仅重试失败项` button. Do not show the success message when `failed > 0`.

In `TaskResultGallery.downloadAll`, await the controller and set local state from the controller snapshot:

```ts
await downloadController.start(inputs);
const saved = downloadController.getSnapshot();
setDownloadState(saved.state === "completed" && saved.failed === 0 ? "success" : "error");
```

Remove the old vague success/error spans from the action row so the shared status is the only completion result. Change the button label to:

```tsx
{downloadState === "downloading"
  ? `正在下载 ${outputs.length} 张…`
  : downloadState === "success"
    ? `再次下载 ${outputs.length} 张`
    : `打包下载 ${outputs.length} 张`}
```

Add only the success color rule:

```css
.download-status .is-success { color: #16734a; font-weight: 700; }
```

- [ ] **Step 5: Run status and gallery tests and verify GREEN**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/DownloadStatus.test.tsx src/web/workbench/TaskResultGallery.test.tsx
```

Expected: both files pass.

- [ ] **Step 6: Commit the visible feedback**

```powershell
git add -- src/web/workbench/DownloadStatus.tsx src/web/workbench/DownloadStatus.test.tsx src/web/workbench/TaskResultGallery.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/workbench.css
git commit -m "fix: show completed batch downloads"
```

### Task 3: Regression verification and Edge acceptance

**Files:**
- Verify only; no unrelated source edits.

- [ ] **Step 1: Run all download-focused tests**

```powershell
npm.cmd test -- --run src/web/lib/download-queue.test.ts src/web/lib/stream-download.test.ts src/web/lib/download-controller.test.ts src/web/workbench/DownloadStatus.test.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/ResultLibrary.test.tsx
```

Expected: all selected test files pass.

- [ ] **Step 2: Run frontend regression tests**

```powershell
npm.cmd test -- --run
```

Expected: all test files pass.

- [ ] **Step 3: Run type checking and production build**

```powershell
npm.cmd run typecheck
npm.cmd run build
```

Expected: both commands exit 0.

- [ ] **Step 4: Verify no unrelated feature was removed**

Search the production bundle and source for the existing canvas route, arrow-key navigation handler, and triple-channel mode. Confirm all are still present and run their focused tests if available.

- [ ] **Step 5: Deploy using the existing project deployment command**

Use the repository's current deployment script only after all local gates pass. Do not reset, restore, or overwrite the dirty worktree.

- [ ] **Step 6: Perform Edge acceptance**

In Edge, open the deployed task center, download a completed task, choose a folder, and verify:

- progress reaches the full item count;
- `正在完成保存…` appears before save close resolves when observable;
- saved files are present in the chosen folder;
- `下载完成，N 张图片已保存到您选择的文件夹` appears;
- the button becomes `再次下载 N 张`;
- canvas and arrow-key result navigation remain available;
- bridge status remains triple with max workers 3.
