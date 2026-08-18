# 自动去水印移除买家秀 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `watermark_removal` 任务只展示和下载图片，完全隔离买家秀生成、编辑与 TXT 下载，同时保持批量替换任务现有行为。

**Architecture:** 以 Worker 返回的有效任务类型作为唯一能力开关。Worker 对自动去水印详情不生成 `scene_reviews`，并拒绝其买家秀写入/重新生成请求；React 任务中心和下载输入同时按 `detail.taskType` 隔离，形成后端保护与前端隐藏两层防线。

**Tech Stack:** TypeScript、Hono、Cloudflare D1、React、Vitest、Testing Library、fflate

---

### Task 1: Worker 隔离自动去水印买家秀数据流

**Files:**
- Modify: `src/worker/router.ts:1237-1376`
- Test: `src/worker/scene-review-routes.test.ts`

- [ ] **Step 1: 写失败测试**

在 `scene-review-routes.test.ts` 增加一个 `workflow_type: "watermark_removal"` 的作业桩，并断言：

```ts
expect((await request("/api/jobs/watermark-job", {}, db)).json()).resolves.toMatchObject({ sceneReviews: [] });
expect((await request("/api/jobs/watermark-job/scenes/scene-1/review", {
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ finalText: "不应保存" }),
}, db)).status).toBe(409);
```

同时断言响应 JSON 为 `{ error: "buyer-review-not-supported" }`，并覆盖 `/review/regenerate`。

- [ ] **Step 2: 验证测试因现有错误行为失败**

Run: `npm test -- --run src/worker/scene-review-routes.test.ts`

Expected: FAIL；自动去水印详情仍生成 `sceneReviews`，写入路由未返回 409。

- [ ] **Step 3: 实现 Worker 能力判断**

在 `router.ts` 增加并复用：

```ts
const supportsBuyerReview = (job: Record<string, unknown>) =>
  job.task_type === "sofa_pipeline" && job.workflow_type !== "watermark_removal";
```

PATCH 和 regenerate 路由读取 job 后先执行：

```ts
if (!supportsBuyerReview(job)) {
  return c.json({ error: "buyer-review-not-supported" }, 409);
}
```

`GET /api/jobs/:id` 在查询场景后，仅当 `supportsBuyerReview(job)` 时构建、补写和返回评价；否则使用：

```ts
const sceneReviews = [];
```

- [ ] **Step 4: 运行 Worker 定向回归**

Run: `npm test -- --run src/worker/scene-review-routes.test.ts src/worker/watermark-routes.test.ts src/worker/router.test.ts`

Expected: PASS，且批量替换评价测试保持通过。

- [ ] **Step 5: 提交**

```bash
git add src/worker/router.ts src/worker/scene-review-routes.test.ts
git commit -m "fix: isolate watermark jobs from buyer reviews"
```

### Task 2: 任务中心隐藏自动去水印买家秀 UI

**Files:**
- Modify: `src/web/workbench/TaskCenter.tsx:250-445`
- Test: `src/web/workbench/TaskCenter.scene-review.test.tsx`

- [ ] **Step 1: 写失败组件测试**

以现有 `detail` 为基础创建自动去水印详情：

```ts
const watermarkDetail = {
  ...detail,
  taskType: "watermark_removal" as const,
  sceneReviews: [sceneReview],
};
```

渲染后断言：

```ts
expect(screen.queryByRole("region", { name: "买家秀评价编辑区" })).not.toBeInTheDocument();
expect(screen.queryByText("买家秀评价")).not.toBeInTheDocument();
```

保留原有 `sofa_pipeline` 测试，证明买家秀编辑仍显示。

- [ ] **Step 2: 验证测试失败**

Run: `npm test -- --run src/web/workbench/TaskCenter.scene-review.test.tsx`

Expected: FAIL；自动去水印详情仍渲染评价编辑区。

- [ ] **Step 3: 实现前端能力开关**

在选中结果附近定义：

```ts
const buyerReviewEnabled = detail?.taskType === "sofa_pipeline";
const selectedReview = buyerReviewEnabled && selectedStep?.sceneId
  ? detail?.sceneReviews?.find((review) => review.sceneId === selectedStep.sceneId)
  : undefined;
```

仅在 `buyerReviewEnabled` 时把评价数据传给画廊，并渲染 `task-activity-panel`：

```tsx
sceneReviews={buyerReviewEnabled ? detail.sceneReviews : undefined}
{buyerReviewEnabled ? <section aria-label="买家秀评价编辑区">...</section> : null}
```

- [ ] **Step 4: 运行任务中心回归**

Run: `npm test -- --run src/web/workbench/TaskCenter.scene-review.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/WorkbenchApp.tasks.test.tsx`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.scene-review.test.tsx
git commit -m "fix: hide buyer reviews for watermark tasks"
```

### Task 3: 下载链路不为自动去水印附加 TXT

**Files:**
- Modify: `src/web/workbench/TaskCenter.tsx`
- Test: `src/web/workbench/TaskCenter.scene-review.test.tsx`
- Test: `src/web/lib/stream-download.scene-review.test.ts`

- [ ] **Step 1: 写失败下载集成测试**

在自动去水印详情中保留一个历史 `sceneReviews` 值，选择成功图片并触发下载；断言传入下载控制器的项目不包含：

```ts
expect(downloadItems.some((item) => item.itemKind === "text" || item.fileName.endsWith(".txt"))).toBe(false);
```

继续保留 `stream-download.scene-review.test.ts` 中批量替换 ZIP 包含 `评价.txt` 的断言。

- [ ] **Step 2: 验证测试失败**

Run: `npm test -- --run src/web/workbench/TaskCenter.scene-review.test.tsx src/web/lib/stream-download.scene-review.test.ts`

Expected: FAIL；历史评价仍可能进入自动去水印下载输入。

- [ ] **Step 3: 隔离下载输入**

确保 `TaskResultGallery` 对自动去水印收到：

```tsx
sceneReviews={detail.taskType === "sofa_pipeline" ? detail.sceneReviews : undefined}
```

不修改通用 ZIP 写入器；它继续对显式传入的文本项目工作，从而不影响批量替换。

- [ ] **Step 4: 运行下载回归**

Run: `npm test -- --run src/web/workbench/TaskCenter.scene-review.test.tsx src/web/lib/stream-download.scene-review.test.ts src/web/workbench/TaskResultGallery.scene-download.test.tsx`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.scene-review.test.tsx
git commit -m "fix: exclude review text from watermark downloads"
```

### Task 4: 全量验证与部署

**Files:**
- Verify: `src/worker/router.ts`
- Verify: `src/web/workbench/TaskCenter.tsx`

- [ ] **Step 1: 运行完整验证**

Run:

```bash
npm test
npm run typecheck
npm run build
python -m pytest bridge/tests -q --ignore=bridge/tests/test_startup_route_config.py
python -m pytest bridge/tests/test_startup_route_config.py -q -k "not environment_scope_is_visible_to_child_and_restores_present_or_absent_values"
```

Expected: 前端、类型检查、构建和可执行的桥接测试全部通过；已知 Windows `WinError 206` 用例保持单独排除。

- [ ] **Step 2: 部署预检与发布**

Run:

```bash
npx wrangler deploy --dry-run
npx wrangler deploy
```

Expected: 上传新的 Worker 和静态资源版本，无 D1 迁移。

- [ ] **Step 3: 线上只读验证**

检查 `/api/health` 返回 200，并确认自动去水印任务详情不返回评价内容；批量替换任务详情仍返回评价内容。不得创建或删除生产任务。

