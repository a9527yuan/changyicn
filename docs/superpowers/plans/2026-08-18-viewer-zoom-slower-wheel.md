# Result Viewer Zoom and Slower Wheel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add instant double-click image enlargement and slow the bottom result-strip wheel navigation without changing existing downloads, selection, keyboard shortcuts, reviews, or bridge behavior.

**Architecture:** Keep navigation ownership in `TaskCenter`, changing only its wheel gate from 300ms to 650ms. Extend `TaskResultGallery` with a bounded object-URL cache and a body-portal lightbox that reuses the current preview URL, so enlargement never makes another network request. CSS supplies the fixed overlay and transform-only transition.

**Tech Stack:** React 19, TypeScript, React Testing Library, Vitest, CSS, Vite.

---

### Task 1: Slow only result-strip wheel navigation

**Files:**
- Modify: `src/web/workbench/TaskCenter.tsx:60`
- Test: `src/web/workbench/TaskCenter.test.tsx:253-291`

- [ ] **Step 1: Write the failing 650ms boundary test**

Update the existing production-scale wheel test so the first wheel event occurs at `1_000`, the second at `1_649` and remains on `result-144.png`, and the third at `1_650` advances to `result-143.png`:

```tsx
const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
fireEvent.wheel(strip, { deltaX: -120 });
expect(await screen.findByRole("img", { name: "result-144.png" })).toBeInTheDocument();
now.mockReturnValue(1_649);
fireEvent.wheel(strip, { deltaX: -120 });
expect(screen.getByRole("img", { name: "result-144.png" })).toBeInTheDocument();
now.mockReturnValue(1_650);
fireEvent.wheel(strip, { deltaX: -120 });
expect(await screen.findByRole("img", { name: "result-143.png" })).toBeInTheDocument();
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskCenter.test.tsx -t "selects all 146 successful images with throttled thumbnail wheel controls"
```

Expected: FAIL because the current 300ms gate allows the event at 1,649ms to advance.

- [ ] **Step 3: Implement the minimal delay change**

```ts
const RESULT_WHEEL_DELAY_MS = 650;
```

- [ ] **Step 4: Run the TaskCenter test file and verify GREEN**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskCenter.test.tsx
```

Expected: all TaskCenter tests pass.

- [ ] **Step 5: Commit the wheel behavior**

```powershell
git add -- src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.test.tsx
git commit -m "fix: slow result wheel navigation"
```

### Task 2: Add instant double-click lightbox

**Files:**
- Modify: `src/web/workbench/TaskResultGallery.tsx:1-260`
- Modify: `src/web/workbench/workbench.css`
- Test: `src/web/workbench/TaskResultGallery.test.tsx`

- [ ] **Step 1: Write failing lightbox interaction tests**

Add tests that render one ready result and assert:

```tsx
const image = await screen.findByRole("img", { name: "front.png" });
fireEvent.doubleClick(image);
expect(screen.getByRole("dialog", { name: "放大查看 front.png" })).toBeInTheDocument();
expect(screen.getByRole("img", { name: "放大查看：front.png" })).toHaveAttribute("src", "blob:front");
expect(api.fetchResult).toHaveBeenCalledTimes(1);
fireEvent.keyDown(window, { key: "Escape" });
expect(screen.queryByRole("dialog", { name: "放大查看 front.png" })).not.toBeInTheDocument();
```

Add a separate test that opens the dialog, double-clicks the enlarged image, and expects the dialog to close. Assert `document.body.style.overflow` is `hidden` while open and restored after close/unmount.

- [ ] **Step 2: Run the gallery tests and verify RED**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskResultGallery.test.tsx -t "double-click"
```

Expected: FAIL because the stage image has no double-click handler and no lightbox dialog exists.

- [ ] **Step 3: Implement the body-portal lightbox**

Import `createPortal` from `react-dom`, add `expanded` state, and open it from the ready stage image:

```tsx
<img
  src={preview.url}
  alt={preview.alt}
  title="双击放大"
  onDoubleClick={() => setExpanded(true)}
/>
```

Render the overlay only when `expanded && preview.state === "ready"`:

```tsx
{expanded && preview.state === "ready" ? createPortal(
  <div className="result-lightbox" role="dialog" aria-modal="true" aria-label={`放大查看 ${preview.alt}`}>
    <button type="button" className="result-lightbox-close" aria-label="关闭放大图片" onClick={() => setExpanded(false)}>×</button>
    <img src={preview.url} alt={`放大查看：${preview.alt}`} onDoubleClick={() => setExpanded(false)} />
  </div>,
  document.body,
) : null}
```

Add an effect active only while expanded that stores/restores `document.body.style.overflow` and closes on `Escape`. Do not intercept `ArrowLeft`, `ArrowRight`, or `Space`; the existing TaskCenter global shortcut remains authoritative.

- [ ] **Step 4: Add transform-only lightbox styles**

Add CSS for `.result-lightbox`, `.result-lightbox img`, and `.result-lightbox-close`: fixed viewport overlay, high z-index, dark translucent background, `object-fit: contain`, `cursor: zoom-out`, and an opacity/scale entrance animation. Add a `prefers-reduced-motion` rule that disables the animation.

- [ ] **Step 5: Run gallery and TaskCenter tests and verify GREEN**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskCenter.test.tsx
```

Expected: both files pass and existing selection/download/keyboard tests remain green.

- [ ] **Step 6: Commit the lightbox**

```powershell
git add -- src/web/workbench/TaskResultGallery.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/workbench.css
git commit -m "feat: enlarge result images on double click"
```

### Task 3: Reuse current and adjacent result previews

**Files:**
- Modify: `src/web/workbench/TaskResultGallery.tsx`
- Test: `src/web/workbench/TaskResultGallery.test.tsx`

- [ ] **Step 1: Write failing cache reuse and cleanup tests**

Use unique `URL.createObjectURL` return values for three results. Select result A, then B, then A again and assert A is not fetched twice:

```tsx
expect(api.fetchResult.mock.calls.filter(([, stepId]) => stepId === "a")).toHaveLength(1);
```

After unmount, assert every created object URL is revoked exactly once. Add a four-result navigation test and assert the oldest URL is revoked when the ready cache exceeds three entries.

- [ ] **Step 2: Run the cache tests and verify RED**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskResultGallery.test.tsx -t "reuses|three previews"
```

Expected: FAIL because the current effect refetches a result after navigation and revokes its URL immediately.

- [ ] **Step 3: Implement a three-entry preview cache**

Keep a component-local `Map<string, PreviewReady | PreviewLoading>` in a ref. A selected ready entry is moved to the end and used synchronously. A missing entry starts one abortable fetch; successful blobs become object URLs, failed entries are removed, and duplicate requests share the loading promise. When the ready map exceeds three entries, revoke and remove the least recently used ready entry that is not the current selected result.

After the selected preview becomes ready, request the previous and next output as silent prefetches. Ignore prefetch failures. On `api` or `jobId` change and on unmount, abort loading entries, revoke all ready URLs, clear the map, and close the lightbox.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskCenter.test.tsx
```

Expected: all focused tests pass.

- [ ] **Step 5: Commit preview reuse**

```powershell
git add -- src/web/workbench/TaskResultGallery.tsx src/web/workbench/TaskResultGallery.test.tsx
git commit -m "perf: reuse adjacent result previews"
```

### Task 4: Complete regression and production verification

**Files:**
- Verify only.

- [ ] **Step 1: Run the complete Web test suite**

```powershell
npm.cmd test -- --run
```

Expected: all test files and tests pass with zero failures.

- [ ] **Step 2: Run TypeScript checking**

```powershell
npm.cmd run typecheck
```

Expected: exit code 0.

- [ ] **Step 3: Run the production build**

```powershell
npm.cmd run build
```

Expected: exit code 0 and Vite produces the Worker/Web assets.

- [ ] **Step 4: Inspect final scope**

```powershell
git status --short
git diff --check origin/release/public-result-selection..HEAD
git diff --stat origin/release/public-result-selection..HEAD
```

Expected: only the design/plan and the five intended result-viewer files are changed; diff checks clean.

