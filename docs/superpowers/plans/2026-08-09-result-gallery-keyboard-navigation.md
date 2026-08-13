# Result Gallery Keyboard Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add global, cyclic arrow-key navigation that keeps the main preview, bottom result strip, and right activity list on the same successful image.

**Architecture:** `TaskCenter` owns the selected result id and derives the navigable list from successful, downloadable, unexpired steps. `TaskResultGallery` accepts that controlled selection while retaining its current standalone fallback, and both result lists scroll their selected item into view.

**Tech Stack:** React, TypeScript, Vitest, Testing Library

---

### Task 1: Specify shared cyclic keyboard navigation

**Files:**
- Modify: `src/web/workbench/TaskCenter.test.tsx`
- Test: `src/web/workbench/TaskCenter.test.tsx`

- [ ] **Step 1: Write the failing integration test**

Add a task detail containing three successful downloadable steps plus failed and pending steps. Render `TaskCenter`, then assert `ArrowRight` selects the next success, `ArrowDown` advances again, `ArrowRight` wraps to the first, and `ArrowLeft` wraps to the last. Assert the preview image name, bottom `aria-pressed`, and right `aria-current` agree after every move. Dispatch an arrow key from the search input and assert selection does not change.

```tsx
fireEvent.keyDown(window, { key: "ArrowRight" });
expect(await screen.findByRole("img", { name: "002_02_侧面.png" })).toBeInTheDocument();
expect(screen.getByRole("listitem", { name: "002_02_侧面.png" })).toHaveAttribute("aria-pressed", "true");
expect(screen.getByText("002_02_侧面.png").closest("article")).toHaveAttribute("aria-current", "true");
fireEvent.keyDown(screen.getByLabelText("搜索任务"), { key: "ArrowLeft" });
expect(screen.getByRole("img", { name: "002_02_侧面.png" })).toBeInTheDocument();
```

- [ ] **Step 2: Run the test to verify RED**

Run: `npm.cmd test -- src/web/workbench/TaskCenter.test.tsx`

Expected: FAIL because arrow keys do not change the selected result and right-side steps have no selected state.

### Task 2: Implement one shared selection source

**Files:**
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/TaskResultGallery.tsx`

- [ ] **Step 1: Add controlled gallery selection**

Extend the gallery props without breaking standalone callers:

```tsx
selectedResultId?: string;
onSelectResult?: (id: string) => void;
```

Resolve the selected output from the controlled id when supplied, otherwise retain the local id. Route thumbnail clicks through `onSelectResult` or local state, and attach refs so the selected thumbnail calls `scrollIntoView({ block: "nearest", inline: "nearest" })`.

- [ ] **Step 2: Add TaskCenter selection and cyclic key handling**

Derive `availableResults` using the same predicate as the gallery. Keep `selectedResultId` valid after polling and default to the latest available result. Install one `window` keydown listener:

```tsx
const offsets = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as const;
const offset = offsets[event.key as keyof typeof offsets];
if (!offset || isEditableTarget(event.target) || availableResults.length === 0) return;
event.preventDefault();
const current = availableResults.findIndex((step) => step.id === selectedResultId);
const start = current >= 0 ? current : availableResults.length - 1;
const next = (start + offset + availableResults.length) % availableResults.length;
setSelectedResultId(availableResults[next].id);
```

Pass the controlled id and setter to `TaskResultGallery`. Mark the matching right-side article with `aria-current="true"`, allow successful result rows to select on click, and scroll the selected right-side row into view. Failed and pending rows remain visible but never enter keyboard navigation.

- [ ] **Step 3: Run focused tests to verify GREEN**

Run: `npm.cmd test -- src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.test.tsx`

Expected: both files PASS.

### Task 3: Regression verification

**Files:**
- Verify only

- [ ] **Step 1: Check stale or conflicting keyboard handlers**

Run: `rg -n "ArrowLeft|ArrowRight|ArrowUp|ArrowDown|selectedResultId" src/web/workbench`

Expected: task filters keep their scoped left/right handler; gallery navigation has one global handler and ignores editable controls.

- [ ] **Step 2: Run the complete frontend and project checks**

Run:

```powershell
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
git diff --check
```

Expected: all commands exit 0. Restore only generated `tsconfig.tsbuildinfo` if the checks modify it; do not overwrite unrelated changes.

- [ ] **Step 3: Commit only the keyboard navigation files when identity is available**

```powershell
git add src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.tsx docs/superpowers/specs/2026-08-09-result-gallery-keyboard-navigation-design.md docs/superpowers/plans/2026-08-09-result-gallery-keyboard-navigation.md
git commit -m "feat: add cyclic result keyboard navigation"
```

If Git identity remains unset, leave the verified changes uncommitted and report that limitation; do not configure identity automatically.
