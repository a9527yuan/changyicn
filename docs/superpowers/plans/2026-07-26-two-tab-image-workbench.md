# Two-Tab Image Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the current multi-page workbench with a two-tab Upload/Results workflow, preserve batch/reference/prompt creation, change new batch outputs to front/side/close/wide, and add permanent owner-scoped task deletion.

**Architecture:** Keep the existing Worker, D1, KV, bridge, draft, and polling contracts. Introduce a focused `UploadWorkspace` that composes the existing batch and image studios, and evolve `TaskCenter` into the single results workspace. Add an owner-scoped task-deletion service that invalidates claimed work before deleting KV assets and D1 rows; add a D1 migration that accepts new `side` and `close` step kinds while retaining legacy kinds for old tasks.

**Tech Stack:** React 19, TypeScript, Vitest, Hono, Cloudflare Workers, D1, KV, Python bridge, Vite, Wrangler.

---

## File map

**Create**

- `migrations/0009_side_close_angles.sql` — expand the `steps.kind` constraint without losing existing rows.
- `src/worker/task-deletion.ts` — collect task asset keys, invalidate claims, delete KV assets, then delete D1 rows.
- `src/worker/task-deletion.test.ts` — owner, race, KV failure, and complete deletion tests.
- `src/web/workbench/UploadWorkspace.tsx` — two-tab upload surface with batch, reference-edit, and prompt modes.
- `src/web/workbench/UploadWorkspace.test.tsx` — upload mode isolation, redirect, and two-tab UI tests.
- src/web/workbench/image-draft-store.ts — IndexedDB persistence for reference-edit and prompt-only drafts.
- src/web/workbench/image-draft-store.test.ts — independent draft restoration and invalid-blob cleanup.
- `src/web/workbench/TaskDeleteDialog.tsx` — accessible single/bulk task deletion confirmation.
- `src/web/workbench/TaskDeleteDialog.test.tsx` — confirmation and failure behavior.

**Modify**

- `src/shared/contracts.ts` — add new step kinds/names and batch model input.
- `src/shared/naming.ts` — plan front/side/close/wide for new jobs.
- `src/shared/naming.test.ts` — exact new output names and legacy resume behavior.
- `migrations/0009_side_close_angles.sql` — preserve all post-0006 step columns and indexes.
- `bridge/prompts.py` — fixed side and close prompts.
- `bridge/runner.py` — use the per-job sofa model when present.
- `bridge/test_full_workbench.py` — fixed prompt and reference-order tests.
- `bridge/tests/test_task6_quality.py` — accept new kinds and reject unknown kinds.
- `src/worker/router.ts` — batch model persistence, deletion route, new-kind retry rules.
- `src/worker/router.test.ts` — batch model claim and new step creation.
- `src/worker/router.tasks.test.ts` — deletion route authentication and ownership.
- `src/worker/state.test.ts` — new per-scene step order.
- `src/web/lib/workbench-api.ts` — delete task API.
- `src/web/workbench/types.ts` — two-page route and delete result types.
- `src/web/workbench/GenerateStudio.tsx` — embedded prompt/reference modes and redirect to results.
- `src/web/workbench/GenerateStudio.test.tsx` — multi-reference and prompt-only embedded behavior.
- `src/web/workbench/WashStudio.tsx` — model input, compact embedding, and updated labels.
- `src/web/workbench/WashStudio.test.tsx` — new four-angle labels and call totals.
- `src/web/workbench/WorkbenchApp.tsx` — only Upload and Results routes.
- `src/web/workbench/WorkbenchApp.test.tsx` — two-tab routing and legacy hash redirects.
- `src/web/workbench/TaskCenter.tsx` — merged task/results view, task selection, deletion, retry, and downloads.
- `src/web/workbench/TaskCenter.test.tsx` — history progress, delete flows, and live results.
- `src/web/workbench/TaskResultGallery.tsx` — group batch outputs by scene and show legacy outputs.
- `src/web/workbench/TaskResultGallery.test.tsx` — front/side/close/wide and old-task compatibility.
- `src/web/workbench/workbench.css` — implement the approved compact layout and remove obsolete V2 blocks.

### Task 1: Change new batch steps to front, side, close, and wide

**Files:**

- Create: `migrations/0009_side_close_angles.sql`
- Modify: `src/shared/contracts.ts`
- Modify: `src/shared/naming.ts`
- Test: `src/shared/naming.test.ts`
- Test: `src/worker/state.test.ts`

- [ ] **Step 1: Write failing naming and order tests**

Add assertions that a new scene plan returns:

```ts
expect(buildScenePlan("001.png", false).map(({ kind, outputName }) => [kind, outputName])).toEqual([
  ["replace", "001_00_替换基础图.png"],
  ["front", "001_01_正面.png"],
  ["side", "001_02_侧面.png"],
  ["close", "001_03_近景.png"],
  ["wide", "001_04_远景.png"],
]);
```

Update the state-order assertion to require `replace → front → side → close → wide`.

- [ ] **Step 2: Run the focused tests and verify red**

Run:

```powershell
npm.cmd test -- --run src/shared/naming.test.ts src/worker/state.test.ts
```

Expected: failures showing `left45/right45` instead of `side/close`.

- [ ] **Step 3: Update the shared contracts and plan**

Use these exact new-job types while retaining exported legacy kinds for reading old tasks:

```ts
export type LegacyStepKind = "left45" | "right45";
export type StepKind = "replace" | "front" | "side" | "close" | "wide" | LegacyStepKind;
export type NewStepKind = Exclude<StepKind, LegacyStepKind>;

export interface PlannedStep {
  kind: NewStepKind;
  angleNumber: "00" | "01" | "02" | "03" | "04";
  angleName: "替换基础图" | "正面" | "侧面" | "近景" | "远景";
  outputName: string;
  formalOutputName?: string;
}
```

Replace the `ANGLES` entries with:

```ts
{ kind: "replace", angleNumber: "00", angleName: "替换基础图" },
{ kind: "front", angleNumber: "01", angleName: "正面" },
{ kind: "side", angleNumber: "02", angleName: "侧面" },
{ kind: "close", angleNumber: "03", angleName: "近景" },
{ kind: "wide", angleNumber: "04", angleName: "远景" },
```

- [ ] **Step 4: Add the D1 migration**

Rebuild `steps` with `kind IN ('replace','front','left45','right45','side','close','wide')`. Copy every existing column, including `attempt_number`, `bridge_node_id`, `result_expires_at`, `review_status`, `reviewed_at`, and `reviewed_by`, then recreate:

```sql
CREATE INDEX idx_steps_claim ON steps(status, job_id, scene_id, step_index);
CREATE INDEX idx_steps_claim_lease ON steps(status, lease_until);
CREATE INDEX idx_steps_result_expiry ON steps(status, result_expires_at);
CREATE INDEX steps_job_status_idx ON steps(job_id, status);
```

Finish the migration with `PRAGMA foreign_key_check;`.

- [ ] **Step 5: Run focused tests and migration validation**

Run:

```powershell
npm.cmd test -- --run src/shared/naming.test.ts src/worker/state.test.ts
npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --local
```

Expected: tests pass; migration applies locally without foreign-key errors.

- [ ] **Step 6: Commit**

```powershell
git add migrations/0009_side_close_angles.sql src/shared/contracts.ts src/shared/naming.ts src/shared/naming.test.ts src/worker/state.test.ts
git commit -m "feat: replace left and right angles with side and close"
```

### Task 2: Update bridge prompts and per-job batch model

**Files:**

- Modify: `bridge/prompts.py`
- Modify: `bridge/runner.py`
- Modify: `bridge/test_full_workbench.py`
- Modify: `bridge/tests/test_task6_quality.py`
- Modify: `src/shared/contracts.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`

- [ ] **Step 1: Write failing bridge prompt tests**

Require:

```python
self.assertIn("自然侧向视角", prompts.build_sofa_prompt("side"))
self.assertIn("产品细节近景", prompts.build_sofa_prompt("close"))
with self.assertRaises(ValueError):
    prompts.build_sofa_prompt("left45")
```

Add a runner test proving `step["model"]` overrides the environment fallback for sofa jobs.

- [ ] **Step 2: Run bridge tests and verify red**

Run:

```powershell
$env:PYTHONDONTWRITEBYTECODE='1'
python -m unittest bridge.test_full_workbench bridge.tests.test_task6_quality -v
```

Expected: `side`/`close` are rejected and the fallback model is still used.

- [ ] **Step 3: Implement the fixed prompts**

Use:

```python
_ANGLE_RULES = {
    "front": "在严格保持第一张图片主沙发及最后一张图片装修场景所有设计不变的前提下，只改变相机为完全正面平视视角。保持原始宽高比，只输出一张独立图片。",
    "side": "在严格保持第一张图片主沙发及最后一张图片装修场景所有设计不变的前提下，只改变相机为能清楚呈现沙发侧面结构的自然侧向平视视角。不得改款或改变产品比例。保持原始宽高比，只输出一张独立图片。",
    "close": "在严格保持第一张图片主沙发及最后一张图片装修场景所有设计不变的前提下，将相机靠近主产品形成产品细节近景，完整保留沙发轮廓、材质、皮纹和缝线，不裁断关键结构。保持原始宽高比，只输出一张独立图片。",
    "wide": "在严格保持第一张图片主沙发及最后一张图片装修场景所有设计不变的前提下，只将相机后移形成完整空间远景。保持原始宽高比，只输出一张独立图片。",
}
```

In `process_step`, select:

```python
sofa_model = step.get("model") if isinstance(step.get("model"), str) and step["model"].strip() else fallback_sofa_model
```

- [ ] **Step 4: Persist the selected batch model**

Extend `CreateBatchJobInput` with `model: string`. Validate non-empty and at most 128 characters. Include the model in the idempotency payload hash, insert it into `jobs.model`, return it in the sofa claim, and use it in the bridge runner.

- [ ] **Step 5: Run focused tests**

Run:

```powershell
$env:PYTHONDONTWRITEBYTECODE='1'
python -m unittest bridge.test_full_workbench bridge.tests.test_task6_quality -v
npm.cmd test -- --run src/worker/router.test.ts
```

Expected: all focused tests pass.

- [ ] **Step 6: Commit**

```powershell
git add bridge/prompts.py bridge/runner.py bridge/test_full_workbench.py bridge/tests/test_task6_quality.py src/shared/contracts.ts src/worker/router.ts src/worker/router.test.ts
git commit -m "feat: add side and close sofa generation prompts"
```

### Task 3: Add permanent owner-scoped task deletion

**Files:**

- Create: `src/worker/task-deletion.ts`
- Create: `src/worker/task-deletion.test.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.tasks.test.ts`

- [ ] **Step 1: Write failing deletion service tests**

Cover these exact outcomes:

```ts
expect(await deleteOwnedTask(env, "job-a", "owner-b")).toEqual({ kind: "not-found" });
expect(await deleteOwnedTask(env, "job-a", "owner-a")).toEqual({ kind: "deleted", id: "job-a" });
expect(env.deletedKeys).toEqual(expect.arrayContaining([
  "jobs/job-a/inputs/main",
  "jobs/job-a/inputs/scenes/scene-a",
  "jobs/job-a/inputs/support/ref-a",
  "jobs/job-a/results/scene-a/result.png",
]));
expect(env.jobs.has("job-a")).toBe(false);
```

Add a KV failure test that expects `{ kind: "asset-cleanup-failed" }` and confirms the D1 job remains.

- [ ] **Step 2: Run tests and verify red**

Run:

```powershell
npm.cmd test -- --run src/worker/task-deletion.test.ts src/worker/router.tasks.test.ts
```

Expected: module and route do not exist.

- [ ] **Step 3: Implement claim invalidation and asset collection**

`deleteOwnedTask` must:

1. Read the owner-scoped job.
2. Set the job to `stopped`.
3. Change claimed steps to `failed`, clear `claim_token` and `lease_until`, and set `error='task-deleted'`.
4. Collect non-null keys from `jobs.main_asset_key`, `scenes.source_asset_key`, `job_support_references.asset_key`, `image_references.asset_key`, and `steps.result_asset_key`.
5. Delete unique KV keys.
6. Only after KV succeeds, run a D1 batch that deletes child rows and then the job.

Return:

```ts
export type DeleteTaskResult =
  | { kind: "deleted"; id: string }
  | { kind: "not-found" }
  | { kind: "asset-cleanup-failed"; message: string };
```

- [ ] **Step 4: Add the authenticated route**

Add wildcard auth for `/api/tasks/*`, then:

```ts
app.delete("/api/tasks/:id", async (c) => {
  const result = await deleteOwnedTask(c.env, c.req.param("id"), c.get("owner"));
  if (result.kind === "not-found") return c.json({ error: "not-found" }, 404);
  if (result.kind === "asset-cleanup-failed") return c.json({ error: "asset-cleanup-failed" }, 503);
  return c.json(result);
});
```

- [ ] **Step 5: Test result-write race rejection**

Create a claimed step, start deletion, then submit its old claim token. Expect result upload to return 409 and its newly written KV key to be removed.

- [ ] **Step 6: Run deletion tests**

Run:

```powershell
npm.cmd test -- --run src/worker/task-deletion.test.ts src/worker/router.tasks.test.ts src/worker/router.test.ts
```

Expected: all deletion, auth, and bridge-race tests pass.

- [ ] **Step 8: Commit**

```powershell
git add src/worker/task-deletion.ts src/worker/task-deletion.test.ts src/worker/router.ts src/worker/router.tasks.test.ts src/worker/router.test.ts
git commit -m "feat: permanently delete owned image tasks"
```

### Task 4: Build the unified Upload workspace

**Files:**

- Create: `src/web/workbench/UploadWorkspace.tsx`
- Create: `src/web/workbench/UploadWorkspace.test.tsx`
- Modify: `src/web/workbench/WashStudio.tsx`
- Modify: `src/web/workbench/WashStudio.test.tsx`
- Modify: `src/web/workbench/GenerateStudio.tsx`
- Modify: `src/web/workbench/GenerateStudio.test.tsx`
- Modify: `src/web/workbench/types.ts`

- [ ] **Step 1: Write failing workspace tests**

Render the workspace and assert:

```tsx
expect(screen.getByRole("button", { name: "批量处理" })).toHaveAttribute("aria-pressed", "true");
fireEvent.click(screen.getByRole("button", { name: "单张改图" }));
expect(screen.getByLabelText("添加参考图")).toHaveAttribute("multiple");
fireEvent.click(screen.getByRole("button", { name: "提示词生图" }));
expect(screen.queryByLabelText("添加参考图")).not.toBeInTheDocument();
```

Also prove switching away and back does not clear the selected mode’s draft.

- [ ] **Step 2: Run tests and verify red**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/UploadWorkspace.test.tsx src/web/workbench/image-draft-store.test.ts src/web/workbench/WashStudio.test.tsx src/web/workbench/GenerateStudio.test.tsx
```

Expected: `UploadWorkspace` is missing.

- [ ] **Step 3: Add embedded component contracts**

Add:

```ts
type EmbeddedStudioProps = {
  embedded?: boolean;
  onOpenTask?: (id: string) => void;
};
```

For `GenerateStudio`, add `variant: "reference" | "prompt"`. `reference` requires at least one reference and keeps source ratio by default. `prompt` hides reference upload and uses `auto`. When `onOpenTask` is supplied, call it immediately after confirmation instead of rendering inline results.

For `WashStudio`, accept the selected `model`, include it in `CreateBatchJobInput`, use the labels `正面/侧面/近景/远景`, and redirect after confirmation.

- [ ] **Step 4: Implement the three-mode workspace**

Keep all three panes mounted and hide inactive panes so mode switches do not erase in-memory drafts:

```tsx
const MODES = [
  { id: "batch", label: "批量处理" },
  { id: "reference", label: "单张改图" },
  { id: "prompt", label: "提示词生图" },
] as const;

<section hidden={mode !== "batch"}><WashStudio embedded model={model} onOpenTask={onOpenTask} /></section>
<section hidden={mode !== "reference"}><GenerateStudio embedded variant="reference" onOpenTask={onOpenTask} /></section>
<section hidden={mode !== "prompt"}><GenerateStudio embedded variant="prompt" onOpenTask={onOpenTask} /></section>
```

Load `/api/image-models` once in `UploadWorkspace`, select the first available model, and pass it into the active studio.

- [ ] **Step 5: Persist reference-edit and prompt drafts independently**

Create `src/web/workbench/image-draft-store.ts` with this contract:

```ts
export type StoredImageDraft = {
  mode: "reference" | "prompt";
  prompt: string;
  model: string;
  count: number;
  explicitRatio: ImageRatio | null;
  references: Array<{ localId: string; name: string; hash: string; type: string; lastModified: number; blob: Blob }>;
  updatedAt: number;
};

export type ImageDraftStore = {
  load(mode: StoredImageDraft["mode"]): Promise<StoredImageDraft | null>;
  save(draft: StoredImageDraft): Promise<void>;
  clear(mode: StoredImageDraft["mode"]): Promise<void>;
};
```

Use one IndexedDB object store keyed by `reference` and `prompt`. `GenerateStudio` restores only its own mode, saves after prompt/reference changes, clears only after successful confirmation, and treats a failed IndexedDB read as an empty draft plus a visible “草稿无法恢复，请重新选择图片” notice.

- [ ] **Step 6: Add batch selection/delete/undo assertions**

Test multi-select, select-all, remove-selected, and undo. Assert that only the draft list changes and no `File` mutation/deletion API is called.

- [ ] **Step 7: Run focused tests**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/UploadWorkspace.test.tsx src/web/workbench/image-draft-store.test.ts src/web/workbench/WashStudio.test.tsx src/web/workbench/GenerateStudio.test.tsx
```

Expected: all workspace tests pass.

- [ ] **Step 8: Commit**

```powershell
git add src/web/workbench/UploadWorkspace.tsx src/web/workbench/UploadWorkspace.test.tsx src/web/workbench/image-draft-store.ts src/web/workbench/image-draft-store.test.ts src/web/workbench/WashStudio.tsx src/web/workbench/WashStudio.test.tsx src/web/workbench/GenerateStudio.tsx src/web/workbench/GenerateStudio.test.tsx src/web/workbench/types.ts
git commit -m "feat: combine batch edit and prompt creation in upload"
```

### Task 5: Collapse the app shell to Upload and Results

**Files:**

- Modify: `src/web/workbench/WorkbenchApp.tsx`
- Modify: `src/web/workbench/WorkbenchApp.test.tsx`
- Modify: `src/web/workbench/types.ts`

- [ ] **Step 1: Write failing two-tab routing tests**

Assert:

```tsx
expect(screen.getAllByRole("navigation")[0]).toHaveTextContent("上传");
expect(screen.getAllByRole("navigation")[0]).toHaveTextContent("结果");
expect(screen.queryByText("首页")).not.toBeInTheDocument();
expect(screen.queryByText("生成")).not.toBeInTheDocument();
expect(screen.queryByText("任务中心")).not.toBeInTheDocument();
```

Add legacy hash tests:

```ts
expect(routeFromHash("#/home")).toEqual({ page: "upload" });
expect(routeFromHash("#/create/reference")).toEqual({ page: "upload", uploadMode: "reference" });
expect(routeFromHash("#/tasks/job-1")).toEqual({ page: "results", taskId: "job-1" });
```

- [ ] **Step 2: Run the shell test and verify red**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/WorkbenchApp.test.tsx
```

Expected: old six-item navigation is present.

- [ ] **Step 3: Implement the two-page route**

Use:

```ts
type NavPage = "upload" | "results";
type Route = { page: NavPage; uploadMode?: "batch" | "reference" | "prompt"; taskId?: string };
```

Render only:

```tsx
<button aria-current={route.page === "upload" ? "page" : undefined}>上传</button>
<button aria-current={route.page === "results" ? "page" : undefined}>结果</button>
```

Route successful submissions to `#/results/<taskId>`. Remove the old dashboard, settings, creation center, separate results library, and batch-composer entry from the shell without deleting their source files yet.

- [ ] **Step 4: Run shell tests**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/AuthProvider.test.tsx
```

Expected: routing and persistent login regressions pass.

- [ ] **Step 5: Commit**

```powershell
git add src/web/workbench/WorkbenchApp.tsx src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/types.ts
git commit -m "feat: reduce workbench navigation to upload and results"
```

### Task 6: Merge task history, progress, results, and deletion

**Files:**

- Create: `src/web/workbench/TaskDeleteDialog.tsx`
- Create: `src/web/workbench/TaskDeleteDialog.test.tsx`
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/TaskCenter.test.tsx`
- Modify: `src/web/workbench/TaskResultGallery.tsx`
- Modify: `src/web/workbench/TaskResultGallery.test.tsx`

- [ ] **Step 1: Write failing API and UI tests**

Add:

```ts
await api.deleteTask("job/a");
expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/tasks/job%2Fa"), expect.objectContaining({ method: "DELETE" }));
```

In `TaskCenter`, test selecting old tasks, true progress values, single deletion, bulk deletion, and a 503 cleanup failure that keeps the task visible.

- [ ] **Step 2: Run focused tests and verify red**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskDeleteDialog.test.tsx
```

Expected: delete APIs/dialog are missing and task/results are still split.

- [ ] **Step 3: Add delete API**

```ts
deleteTask(id: string, signal?: AbortSignal): Promise<{ kind: "deleted"; id: string }> {
  return this.request(`/tasks/${encodeURIComponent(id)}`, { method: "DELETE", signal })
    .then((response) => response.json());
}
```

Bulk deletion in the UI must call `deleteTask` with a maximum concurrency of two and use `Promise.allSettled` so one failure does not hide other successes.

- [ ] **Step 4: Implement accessible confirmation**

`TaskDeleteDialog` must list the task count and state:

> 删除后，网站中的任务记录、进度和全部结果会被彻底清除。电脑中的原图不会删除。

Require a second click on “确认删除”. Escape and “取消” close without calling the API.

- [ ] **Step 5: Build the approved results layout**

Use one responsive grid:

```tsx
<div className="results-workspace">
  <TaskList selectedIds={selectedIds} onSelect={selectTask} />
  <TaskDetail task={detail}>
    <TaskResultGallery jobId={detail.id} steps={detail.steps} />
  </TaskDetail>
</div>
```

Show live totals, pause/resume/stop, retry failed, download existing results, single delete, and selection-based bulk delete. Do not show review controls or fabricated counts.

- [ ] **Step 6: Preserve old task rendering**

Map legacy `left45/right45` to labels “左前45度/右前45度” only for old stored steps. New `side/close` display “侧面/近景”. Do not mutate or requeue old tasks.

- [ ] **Step 7: Run results tests**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskDeleteDialog.test.tsx src/web/lib/workbench-api.test.ts
```

Expected: all results and deletion tests pass.

- [ ] **Step 8: Commit**

```powershell
git add src/web/lib/workbench-api.ts src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskDeleteDialog.tsx src/web/workbench/TaskDeleteDialog.test.tsx
git commit -m "feat: merge task progress results and deletion"
```

### Task 7: Implement the approved compact visual system

**Files:**

- Modify: `src/web/workbench/workbench.css`
- Test: `src/web/workbench/WorkbenchApp.test.tsx`
- Test: `src/web/workbench/TaskCenter.test.tsx`

- [ ] **Step 1: Add structural class assertions**

Assert the shell contains `two-tab-nav`, upload mode controls use `aria-pressed`, and results use `results-workspace`. Assert no `CREATIVE WORKBENCH` or old six-link navigation exists.

- [ ] **Step 2: Run tests and verify red**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/TaskCenter.test.tsx
```

Expected: new structural classes are absent.

- [ ] **Step 3: Replace obsolete V2 overrides**

Implement the approved tokens:

```css
:root {
  --workbench-bg: #f3f5f2;
  --workbench-surface: #ffffff;
  --workbench-ink: #27312c;
  --workbench-muted: #7d857f;
  --workbench-line: #dce1dc;
  --workbench-green: #315a48;
  --workbench-danger: #9e4f49;
}
```

Desktop results use `340px minmax(0,1fr)`; at `850px` collapse to one column. Keep motion only for real progress/loading and disable it under `prefers-reduced-motion`.

- [ ] **Step 4: Scan for obsolete production copy**

Run:

```powershell
rg -n -g '!*.test.*' 'CREATIVE WORKBENCH|首页|任务中心|结果库|继续上传下一批|左前45度|右前45度' src/web
```

Expected: only intentional legacy-result labels may remain; old navigation and brand strings return no matches.

- [ ] **Step 5: Run focused UI tests**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/UploadWorkspace.test.tsx src/web/workbench/TaskCenter.test.tsx
```

Expected: all focused UI tests pass.

- [ ] **Step 6: Commit**

```powershell
git add src/web/workbench/workbench.css src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/TaskCenter.test.tsx
git commit -m "style: ship compact upload and results workbench"
```

### Task 8: Full verification, migration, and Cloudflare release

**Files:**

- Verify all files changed in Tasks 1–7.

- [ ] **Step 1: Run the complete frontend and Worker suite**

Run:

```powershell
npm.cmd test -- --run
```

Expected: zero failed test files and zero failed tests.

- [ ] **Step 2: Run the complete bridge suite**

Run:

```powershell
$env:PYTHONDONTWRITEBYTECODE='1'
python -m unittest discover -s bridge -p 'test*.py' -v
```

Expected: `OK`.

- [ ] **Step 3: Run typecheck and production build**

Run:

```powershell
npm.cmd run typecheck
npm.cmd run build
```

Expected: both exit 0 and Vite emits `dist/index.html`, one CSS asset, and one JS asset.

- [ ] **Step 4: Review the exact release diff**

Run:

```powershell
git status --short
git diff --check HEAD~7..HEAD
git diff --stat HEAD~7..HEAD
```

Expected: only planned source, tests, migration, and docs are present; existing unrelated cache or preview files remain untouched.

- [ ] **Step 5: Apply the remote D1 migration**

Run:

```powershell
npx.cmd wrangler d1 migrations apply changyicn-sofa-pipeline --remote
```

Expected: migration `0009_side_close_angles.sql` applies successfully.

- [ ] **Step 6: Deploy the Worker and static assets**

Run:

```powershell
npx.cmd wrangler deploy
```

Expected: deployment succeeds for custom domain `app.changyicn.com` and returns a new version ID.

- [ ] **Step 7: Verify production without creating an image task**

Fetch `/`, its emitted JS, and CSS. Verify:

- HTTP 200 for all three.
- JavaScript contains “上传”, “结果”, “批量处理”, “单张改图”, “提示词生图”, “侧面”, and “近景”.
- JavaScript does not contain `CREATIVE WORKBENCH` or the old six-link navigation.
- CSS contains `two-tab-nav` and `results-workspace`.
- Anonymous `/api/tasks` remains unauthorized.

- [ ] **Step 8: Final commit if verification generated tracked files**

Restore only generated build cache files known to be produced by TypeScript. Do not modify the user’s existing unrelated cache or `.superpowers/brainstorm` files.

