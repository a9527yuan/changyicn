# Stable Batch Download Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make task ZIP downloads survive transient result-fetch failures and large result sets while reporting useful progress.

**Architecture:** Keep result fetching and ZIP creation in `stream-download.ts`, but split retry/concurrency policy from archive output. Use `fflate` streaming ZIP output with the File System Access API when available; otherwise build bounded ZIP volumes. Expose progress and structured failures to `TaskResultGallery` without changing single-image download behavior.

**Tech Stack:** React, TypeScript, Vitest, Testing Library, fflate, File System Access API

---

### Task 1: Retry policy and bounded fetching

**Files:**
- Modify: `src/web/lib/stream-download.ts`
- Test: `src/web/lib/stream-download.test.ts`

- [ ] **Step 1: Write failing retry tests**

Add tests proving that a transient fetch rejection succeeds on the third attempt, an HTTP-style permanent error stops after one attempt, and active fetches never exceed three. Use fake timers for retry delays and counters around a real async fetcher.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm.cmd test -- --run src/web/lib/stream-download.test.ts`

Expected: FAIL because retry classification and bounded fetching do not exist.

- [ ] **Step 3: Add minimal retry primitives**

Add exported types `DownloadProgress`, `DownloadFailure`, and `DownloadOptions`. Implement `fetchWithRetry(output, fetchResult, options, signal)` with three attempts, 250/750 ms waits, abort propagation, and permanent handling for errors carrying status 400, 401, 403, 404, or 410. Implement a three-worker queue that preserves output order in its returned results.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `npm.cmd test -- --run src/web/lib/stream-download.test.ts`

Expected: PASS for retry and concurrency tests.

- [ ] **Step 5: Commit**

Run: `git add src/web/lib/stream-download.ts src/web/lib/stream-download.test.ts && git commit -m "fix: retry bounded batch result downloads"`

### Task 2: Streaming ZIP and bounded fallback volumes

**Files:**
- Modify: `src/web/lib/stream-download.ts`
- Test: `src/web/lib/stream-download.test.ts`

- [ ] **Step 1: Write failing archive-output tests**

Add tests for one streaming ZIP writer receiving incremental chunks and closing once, a fallback batch of 45 outputs producing three ZIP files with a 20/20/5 split, unique Windows-safe names, and a failed output being returned in `failures` without discarding successful volumes.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm.cmd test -- --run src/web/lib/stream-download.test.ts`

Expected: FAIL because the current implementation builds one in-memory archive and rejects on the first failed image.

- [ ] **Step 3: Implement incremental and fallback writers**

Extend `DownloadEnvironment` with `showSaveFilePicker` and writable methods accepting `Uint8Array | Blob`. Use `fflate.Zip` plus `ZipPassThrough` to enqueue each successful image and write emitted chunks to the selected file in order. If streaming save is unavailable, split outputs into groups of 20 and call existing `zipSync` once per volume. Return `{ mode, fileCount, completed, failures }`.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `npm.cmd test -- --run src/web/lib/stream-download.test.ts`

Expected: PASS for streaming, volume, naming, and partial-failure tests.

- [ ] **Step 5: Commit**

Run: `git add src/web/lib/stream-download.ts src/web/lib/stream-download.test.ts && git commit -m "fix: stream and split large result archives"`

### Task 3: Progress, cancellation, and failed-item retry UI

**Files:**
- Modify: `src/web/workbench/TaskResultGallery.tsx`
- Test: `src/web/workbench/TaskResultGallery.test.tsx`

- [ ] **Step 1: Write failing gallery tests**

Add interaction tests asserting that the button reports `正在下载 2 / 5`, repeated clicks stay disabled, user cancellation returns to idle without an error banner, partial completion reports the failed count, and `重试失败的 1 张` sends only failed step IDs.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm.cmd test -- --run src/web/workbench/TaskResultGallery.test.tsx`

Expected: FAIL because the gallery only has idle/downloading/success/error states.

- [ ] **Step 3: Implement the download state model**

Replace the string state with `{ phase, completed, total, failures }`. Pass `onProgress` into `downloadResultGroups`, keep the current output map, detect `AbortError` as cancellation, show precise status text, and expose a retry button whose group contains only failed outputs. Preserve the current preview anchor and single-image filename.

- [ ] **Step 4: Run gallery and library tests and verify GREEN**

Run: `npm.cmd test -- --run src/web/workbench/TaskResultGallery.test.tsx src/web/lib/stream-download.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

Run: `git add src/web/workbench/TaskResultGallery.tsx src/web/workbench/TaskResultGallery.test.tsx && git commit -m "fix: show resilient batch download progress"`

### Task 4: Regression and browser verification

**Files:**
- Modify only if verification exposes a defect in files already listed above.

- [ ] **Step 1: Run the complete automated suite**

Run: `npm.cmd test -- --run`

Expected: all tests PASS.

- [ ] **Step 2: Run static verification**

Run: `npm.cmd run typecheck`

Expected: exit code 0.

Run: `npm.cmd run build`

Expected: production build completes with exit code 0.

- [ ] **Step 3: Verify locally in Chrome or Edge**

Open a completed result task, download a small task, then a task above 20 images. Confirm progress increments, the ZIP opens, filenames and image counts match, canceling the picker is harmless, and a simulated transient request failure retries automatically.

- [ ] **Step 4: Review the diff for scope and preservation**

Run: `git diff HEAD~3 -- src/web/lib/stream-download.ts src/web/lib/stream-download.test.ts src/web/workbench/TaskResultGallery.tsx src/web/workbench/TaskResultGallery.test.tsx`

Expected: only download reliability, progress, and their tests changed; unrelated dirty files remain untouched.

- [ ] **Step 5: Record verification**

Append the exact commands and outcomes to the handoff message. Do not deploy until local verification is green and deployment is explicitly authorized.
