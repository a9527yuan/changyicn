# Remove Upload Image Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make “上传与创作” expose only the batch-processing workflow while preserving historical image-task results.

**Architecture:** Simplify `UploadWorkspace` to render `WashStudio` directly and normalize every legacy upload/create hash to the batch upload root. Do not remove Worker image task types or result APIs because existing jobs still depend on them.

**Tech Stack:** React, TypeScript, Vitest, Testing Library, Vite

---

### Task 1: Lock the batch-only behavior with tests

**Files:**
- Create: `src/web/workbench/UploadWorkspace.batch-only.test.tsx`
- Modify: `src/web/workbench/UploadWorkspace.test.tsx`
- Modify: `src/web/workbench/WorkbenchApp.test.tsx`

- [ ] **Step 1: Write the failing regression test**

```tsx
it("shows only batch processing", async () => {
  render(<UploadWorkspace api={api as never} onOpenTask={vi.fn()} />);
  await screen.findByText("GPT Image 2");
  expect(screen.queryByRole("navigation", { name: "上传模式" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "单张改图" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "提示词生图" })).not.toBeInTheDocument();
  expect(screen.getByTestId("upload-pane-batch")).toBeInTheDocument();
});

it("normalizes removed upload modes to batch", () => {
  expect(routeFromHash("#/upload/reference")).toEqual({ page: "upload" });
  expect(routeFromHash("#/upload/prompt")).toEqual({ page: "upload" });
  expect(routeFromHash("#/create/generate")).toEqual({ page: "upload" });
});
```

- [ ] **Step 2: Run the new test and verify RED**

Run: `npm.cmd test -- src/web/workbench/UploadWorkspace.batch-only.test.tsx`

Expected: FAIL because the two buttons still exist and legacy hashes still select removed modes.

- [ ] **Step 3: Remove obsolete three-mode assertions from existing tests**

Delete the two `UploadWorkspace.test.tsx` cases that click between three modes, and update the legacy route expectations in `WorkbenchApp.test.tsx` to `{ page: "upload" }`.

### Task 2: Render only the batch workflow

**Files:**
- Modify: `src/web/workbench/UploadWorkspace.tsx`

- [ ] **Step 1: Remove mode state and image-generation dependencies**

Remove `GenerateStudio`, `createImageDraftStore`, `ImageDraftStore`, `MODES`, `Mode`, `imageDraftStore`, `initialMode`, and the mode synchronization effect.

- [ ] **Step 2: Replace the switcher and panes with the batch panel**

```tsx
{policy?.ready ? (
  <section data-testid="upload-pane-batch">
    <WashStudio api={api} embedded model={PRIMARY_IMAGE_MODEL} draftStore={batchStore} onOpenTask={onOpenTask} />
  </section>
) : null}
```

Change the heading description to explain uploading product and scene images rather than choosing a mode.

- [ ] **Step 3: Run focused tests and verify GREEN**

Run: `npm.cmd test -- src/web/workbench/UploadWorkspace.batch-only.test.tsx src/web/workbench/UploadWorkspace.test.tsx`

Expected: all focused tests pass.

### Task 3: Normalize legacy routes

**Files:**
- Modify: `src/web/workbench/WorkbenchApp.tsx`
- Modify: `src/web/workbench/types.ts`

- [ ] **Step 1: Remove upload-mode routing**

Make both `upload` and legacy `create` sections return `{ page: "upload" }`, remove `UPLOAD_MODES`, remove `uploadMode` from `WorkbenchRoute`, and stop passing `initialMode` to `UploadWorkspace`.

- [ ] **Step 2: Restrict the public upload mode type**

```ts
export type UploadMode = "batch";
```

- [ ] **Step 3: Run routing tests**

Run: `npm.cmd test -- src/web/workbench/UploadWorkspace.batch-only.test.tsx src/web/workbench/WorkbenchApp.test.tsx`

Expected: all routing tests pass.

### Task 4: Verify the final state

**Files:**
- Verify only

- [ ] **Step 1: Scan for removed UI labels in active entry files**

Run: `rg -n "单张改图|提示词生图|upload-pane-reference|upload-pane-prompt" src/web/workbench/UploadWorkspace.tsx src/web/workbench/WorkbenchApp.tsx`

Expected: no matches.

- [ ] **Step 2: Run all root tests**

Run: `node_modules\\.bin\\vitest.cmd run --dir src`

Expected: zero failures.

- [ ] **Step 3: Run typecheck and build**

Run: `npm.cmd run typecheck`

Run: `npm.cmd run build`

Expected: both commands exit 0.

- [ ] **Step 4: Review diff and preserve unrelated changes**

Run: `git diff --check`

Run: `git status --short`

Expected: no whitespace errors; unrelated download, results, and infinite-canvas changes remain untouched.
