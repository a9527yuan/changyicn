# 场景筛选、评价 TXT 与批量下载实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不覆盖画布、左右键导航、三通道和现有下载控制的前提下，为任务中心增加画面筛选、场景评价编辑，以及图片与 `评价.txt` 按场景一起可靠保存。

**Architecture:** 场景评价使用独立 D1 表并通过任务详情接口返回；本地模板在服务端确定性生成，AI 只在用户点击时调用。任务中心负责筛选和当前选择，画廊负责评价抽屉；现有下载队列扩展为支持图片/文本两种项目和场景子目录，仍以目录写入完成或 ZIP 保存完成作为最终成功条件。

**Tech Stack:** React 19、TypeScript、Vitest、Hono、Cloudflare D1/KV/Workers AI、File System Access API、fflate。

---

## 文件结构

- `src/shared/scene-review.ts`：本地评价、TXT 格式和安全文本限制。
- `migrations/0012_scene_reviews.sql`：场景评价持久化表。
- `src/worker/router.ts`：任务详情、手动保存和 AI 重新生成接口。
- `src/web/workbench/types.ts`：场景评价和任务详情类型。
- `src/web/lib/workbench-api.ts`：评价接口客户端与响应映射。
- `src/web/workbench/SceneReviewDrawer.tsx`：紧凑评价抽屉和自动保存状态。
- `src/web/workbench/TaskCenter.tsx`：画面类型/结果状态筛选和键盘导航范围。
- `src/web/workbench/TaskResultGallery.tsx`：筛选结果、评价入口和场景下载清单。
- `src/web/lib/stream-download.ts`：子目录、文本项目、目录/ZIP 一致输出。
- `src/web/lib/download-controller.ts`、`src/web/workbench/DownloadStatus.tsx`：图片/TXT 独立计数和真实保存完成提示。
- 相邻 `*.test.ts(x)`：所有新行为的失败测试和回归测试。

### Task 1：场景评价领域函数

**Files:**
- Create: `src/shared/scene-review.ts`
- Create: `src/shared/scene-review.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
expect(buildLocalSceneReview({ sceneName: "奶油风客厅", taskName: "沙发洗图" }))
  .toContain("奶油风客厅");
expect(formatSceneReviewTxt(review)).toBe(
  "【自动买家评价】\n很好看\n\n【任务说明 / 提示词】\n保持沙发不变\n\n【手动补充】\n无",
);
expect(normalizeReviewText(" x ", 1)).toBe("x");
```

- [ ] **Step 2: 验证 RED**

Run: `npm.cmd test -- src/shared/scene-review.test.ts`

Expected: FAIL，模块尚不存在。

- [ ] **Step 3: 最小实现**

```ts
export type SceneReview = {
  sceneId: string; position: number; sourceName: string; groupName: string;
  automaticText: string; automaticSource: "local" | "ai";
  promptSnapshot: string; manualText: string; updatedAt: string;
};

export function buildLocalSceneReview(input: { sceneName: string; taskName: string }): string {
  return `${input.sceneName}的整体效果很自然，沙发与空间搭配协调，画面干净耐看。`;
}

export function formatSceneReviewTxt(review: Pick<SceneReview, "automaticText" | "promptSnapshot" | "manualText">): string {
  return `【自动买家评价】\n${review.automaticText}\n\n【任务说明 / 提示词】\n${review.promptSnapshot || "无"}\n\n【手动补充】\n${review.manualText || "无"}`;
}
```

- [ ] **Step 4: 验证 GREEN**

Run: `npm.cmd test -- src/shared/scene-review.test.ts`

Expected: PASS。

### Task 2：D1 场景评价接口

**Files:**
- Create: `migrations/0012_scene_reviews.sql`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`
- Modify: `wrangler.jsonc`

- [ ] **Step 1: 写失败路由测试**

```ts
expect((await app.request("/api/jobs/job-1", auth, env)).json()).toMatchObject({
  sceneReviews: [{ sceneId: "scene-1", automaticSource: "local" }],
});
expect(await patchReview("job-1", "scene-1", { manualText: "布料质感很好" })).toMatchObject({ manualText: "布料质感很好" });
expect(await regenerateReview("job-1", "scene-1")).toMatchObject({ automaticSource: "ai" });
```

同时覆盖跨用户 404、超长文本 413、AI 超时/空文本不覆盖旧评价。

- [ ] **Step 2: 验证 RED**

Run: `npm.cmd test -- src/worker/router.test.ts -t "scene review"`

Expected: FAIL，路由和表尚不存在。

- [ ] **Step 3: 创建表并实现接口**

```sql
CREATE TABLE scene_reviews (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  automatic_text TEXT NOT NULL CHECK(length(automatic_text) <= 2000),
  automatic_source TEXT NOT NULL CHECK(automatic_source IN ('local','ai')),
  prompt_snapshot TEXT NOT NULL CHECK(length(prompt_snapshot) <= 8000),
  manual_text TEXT NOT NULL DEFAULT '' CHECK(length(manual_text) <= 4000),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(job_id, scene_id)
);
```

新增：

```text
PATCH /api/jobs/:jobId/scenes/:sceneId/review
POST  /api/jobs/:jobId/scenes/:sceneId/review/regenerate
```

任务详情读取场景并为缺失记录生成确定性本地评价；AI 成功且文本合法时才更新正文。

- [ ] **Step 4: 验证 GREEN**

Run: `npm.cmd test -- src/worker/router.test.ts -t "scene review"`

Expected: PASS。

### Task 3：前端类型和 API 映射

**Files:**
- Modify: `src/web/workbench/types.ts`
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/web/lib/workbench-api.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
expect(await api.getTask("job-1")).toMatchObject({
  sceneReviews: [{ sceneId: "scene-1", groupName: "客厅" }],
});
await api.updateSceneReview("job-1", "scene-1", "补充文字");
await api.regenerateSceneReview("job-1", "scene-1");
```

- [ ] **Step 2: 验证 RED**

Run: `npm.cmd test -- src/web/lib/workbench-api.test.ts -t "scene review"`

Expected: FAIL，新方法不存在。

- [ ] **Step 3: 最小映射**

`TaskDetail` 新增 `sceneReviews?: SceneReview[]`；客户端使用现有 `PATCH/POST` 同源凭证和统一错误处理。

- [ ] **Step 4: 验证 GREEN**

Run: `npm.cmd test -- src/web/lib/workbench-api.test.ts`

Expected: PASS。

### Task 4：画面筛选和评价抽屉

**Files:**
- Create: `src/web/workbench/SceneReviewDrawer.tsx`
- Create: `src/web/workbench/SceneReviewDrawer.test.tsx`
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/TaskCenter.test.tsx`
- Modify: `src/web/workbench/TaskResultGallery.tsx`
- Modify: `src/web/workbench/TaskResultGallery.test.tsx`
- Modify: `src/web/workbench/workbench.css`

- [ ] **Step 1: 写筛选失败测试**

```ts
fireEvent.change(screen.getByLabelText("画面类型"), { target: { value: "front" } });
expect(screen.getByRole("listitem", { name: /正面/ })).toBeInTheDocument();
expect(screen.queryByRole("listitem", { name: /远景/ })).not.toBeInTheDocument();
fireEvent.change(screen.getByLabelText("结果状态"), { target: { value: "failed" } });
expect(screen.getByText("生成失败")).toBeInTheDocument();
```

覆盖当前图片被排除后选择首个可预览结果、空结果状态、左右键只在筛选后的成功图片间移动、输入框内左右键不导航。

- [ ] **Step 2: 写评价抽屉失败测试**

```ts
expect(screen.queryByRole("complementary", { name: "场景评价" })).not.toBeInTheDocument();
fireEvent.click(screen.getByRole("button", { name: "评价 TXT" }));
expect(screen.getByDisplayValue("本地评价")).toBeInTheDocument();
fireEvent.change(screen.getByLabelText("手动补充"), { target: { value: "颜色很耐看" } });
await waitFor(() => expect(api.updateSceneReview).toHaveBeenCalledWith("job-1", "scene-1", "颜色很耐看"));
```

覆盖切换场景、关闭再开不丢内容、保存失败保留输入、AI 失败保留旧评价。

- [ ] **Step 3: 验证 RED**

Run: `npm.cmd test -- src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/SceneReviewDrawer.test.tsx`

Expected: FAIL，新控件不存在。

- [ ] **Step 4: 实现紧凑 UI**

结果区顶部只增加两个 40px 高下拉框和一个“评价 TXT”按钮；抽屉宽 320px，从大图右侧展开，不改变任务列表和动态栏。颜色沿用现有绿色/灰白系统，唯一强调为抽屉顶部场景标签；保留可见键盘焦点和移动端单列。

- [ ] **Step 5: 验证 GREEN**

Run: `npm.cmd test -- src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/SceneReviewDrawer.test.tsx`

Expected: PASS。

### Task 5：图片与 TXT 同队列、同目录、同完成判定

**Files:**
- Modify: `src/web/lib/download-queue.ts`
- Modify: `src/web/lib/stream-download.ts`
- Modify: `src/web/lib/stream-download.test.ts`
- Modify: `src/web/lib/download-controller.ts`
- Modify: `src/web/lib/download-controller.test.ts`
- Modify: `src/web/workbench/DownloadStatus.tsx`
- Modify: `src/web/workbench/DownloadStatus.test.tsx`
- Modify: `src/web/workbench/TaskResultGallery.tsx`
- Modify: `src/web/workbench/TaskResultGallery.test.tsx`

- [ ] **Step 1: 写下载结构失败测试**

```ts
expect(savedNames).toEqual([
  "任务名称/01_客厅/00_基础图.png",
  "任务名称/01_客厅/01_正面.png",
  "任务名称/01_客厅/评价.txt",
]);
expect(await readZipEntries()).toEqual(savedNames.slice(1));
```

覆盖 UTF-8 TXT、目录/ZIP 同结构、TXT 写入失败不显示全量完成、只重试失败 TXT、保存 Promise 完成前保持“正在完成保存…”。

- [ ] **Step 2: 验证 RED**

Run: `npm.cmd test -- src/web/lib/stream-download.test.ts src/web/lib/download-controller.test.ts src/web/workbench/DownloadStatus.test.tsx src/web/workbench/TaskResultGallery.test.tsx`

Expected: FAIL，下载项目不支持文本和子目录。

- [ ] **Step 3: 扩展通用下载项目**

```ts
export type DownloadOutput = {
  jobId: string; stepId: string; fileName: string; order: number;
  itemKind?: "image" | "text";
  folderPath?: string[];
  textContent?: string;
  downloadable?: boolean; expired?: boolean;
};
```

`textContent` 存在时不请求图片接口；目录 sink 逐级创建安全子目录，ZIP sink 使用相同 `/` 路径。控制器从队列项目计算图片/TXT 成功和失败数量。

- [ ] **Step 4: 更新完成提示**

有 TXT 时显示：`下载完成：N 张图片、M 个评价 TXT 已保存到您选择的文件夹`；仅图片下载保持现有文案，避免结果库回归。

- [ ] **Step 5: 验证 GREEN**

Run: `npm.cmd test -- src/web/lib/stream-download.test.ts src/web/lib/download-controller.test.ts src/web/workbench/DownloadStatus.test.tsx src/web/workbench/TaskResultGallery.test.tsx`

Expected: PASS。

### Task 6：回归、部署和 GitHub 同步

**Files:**
- Verify only, then commit the exact feature files.

- [ ] **Step 1: 定向回归**

Run: `npm.cmd test -- src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/InfiniteCanvasPage.test.tsx src/web/workbench/WorkbenchApp.test.tsx src/worker/router.test.ts`

Expected: PASS；画布入口、左右键、三通道状态和原下载行为均保留。

- [ ] **Step 2: 全量验证**

Run: `npm.cmd test`

Run: `npm.cmd run typecheck`

Run: `npm.cmd run build`

Expected: 全部退出码 0。

- [ ] **Step 3: 部署验证**

应用 `0012_scene_reviews.sql`，再执行 Cloudflare 部署。使用 Edge/Chrome 真实选择目录，确认图片、TXT、失败重试和最终提示。

- [ ] **Step 4: 精确提交和推送**

仅暂存本计划列出的文件，使用 `git diff --cached --name-only` 核对，避免把 `__pycache__`、`tsconfig.tsbuildinfo` 或无关未提交改动带入。推送到公开 GitHub 仓库当前功能分支。
