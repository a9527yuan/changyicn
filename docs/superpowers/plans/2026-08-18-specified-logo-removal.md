# 每批指定 Logo 去水印 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将自动去水印改为每批上传一个指定 Logo，在本地多尺度定位后只修复匹配遮罩区域，并从自动去水印任务中彻底移除买家秀能力。

**Architecture:** Worker 为去水印任务保存私有 Logo 资产并把它加入 bridge claim；Python 使用 OpenCV/NumPy 定位 Logo，Pillow 保证遮罩外像素不变和原格式输出。`not_found` 作为成功结果回传，Worker 持久化检测结果；React 显示 Logo 上传、检测状态和纯图片下载，买家秀只对 `sofa_pipeline` 开放。

**Tech Stack:** TypeScript、Hono、Cloudflare D1/KV、React、Vitest、Testing Library、Python 3.12、OpenCV、NumPy、Pillow

---

### Task 1: 数据库与共享任务契约

**Files:**
- Create: `migrations/0014_specified_watermark_logo.sql`
- Modify: `src/shared/contracts.ts`
- Modify: `src/web/workbench/types.ts`
- Test: `bridge/tests/test_database_migration.py`
- Test: `src/shared/contracts.watermark.test.ts`

- [ ] **Step 1: 写迁移与契约失败测试**

要求迁移包含：

```sql
ALTER TABLE jobs ADD COLUMN watermark_logo_asset_key TEXT;
ALTER TABLE steps ADD COLUMN watermark_outcome TEXT
  CHECK (watermark_outcome IS NULL OR watermark_outcome IN ('removed','not_found'));
```

契约测试要求 claim 含 `logoAssetKey`，步骤结果允许 `removed | not_found`。

- [ ] **Step 2: 运行测试并确认失败**

Run: `python -m pytest bridge/tests/test_database_migration.py -q && npm test -- --run src/shared/contracts.watermark.test.ts`

Expected: FAIL，字段和类型尚不存在。

- [ ] **Step 3: 创建迁移并更新类型**

在 `WatermarkRemovalClaim` 增加：

```ts
logoAssetKey: string;
```

在 `TaskStep` 增加：

```ts
watermarkOutcome?: "removed" | "not_found" | null;
```

- [ ] **Step 4: 运行定向测试**

Run: `python -m pytest bridge/tests/test_database_migration.py -q && npm test -- --run src/shared/contracts.watermark.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add migrations/0014_specified_watermark_logo.sql src/shared/contracts.ts src/web/workbench/types.ts bridge/tests/test_database_migration.py src/shared/contracts.watermark.test.ts
git commit -m "feat: add specified watermark logo contract"
```

### Task 2: Worker 私有 Logo 上传、确认门禁与 claim

**Files:**
- Modify: `src/worker/router.ts:628-699,1399-1442`
- Replace/extend: `src/worker/watermark-routes.test.ts`

- [ ] **Step 1: 写失败路由测试**

覆盖以下行为：

```ts
PUT /api/watermark-jobs/:id/logo
```

- 仅任务所有者可上传；
- 仅草稿状态可写；
- 只接受 `image/jpeg|image/png|image/webp`；
- 最大 10 MiB；
- KV key 固定为 `jobs/{jobId}/inputs/watermark/logo`；
- 缺 Logo 时 confirm 返回 409 `{ error: "logo-not-ready" }`；
- claim 返回 `logoAssetKey`。

- [ ] **Step 2: 验证测试失败**

Run: `npm test -- --run src/worker/watermark-routes.test.ts`

Expected: FAIL，Logo 路由和确认门禁不存在。

- [ ] **Step 3: 实现 Logo 路由与确认检查**

新增常量：

```ts
const WATERMARK_LOGO_MAX_BYTES = 10 * 1024 * 1024;
```

上传成功后：

```ts
await c.env.DB.prepare(
  "UPDATE jobs SET watermark_logo_asset_key=? WHERE id=? AND owner_id=? AND status='draft' AND workflow_type='watermark_removal'"
).bind(key, id, c.get("owner")).run();
```

confirm 在检查所有 scene 资产后检查 `watermark_logo_asset_key`。claim SELECT 加入该列并返回 `logoAssetKey`。

- [ ] **Step 4: 运行 Worker 回归**

Run: `npm test -- --run src/worker/watermark-routes.test.ts src/worker/router.test.ts src/worker/image-routes.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/worker/router.ts src/worker/watermark-routes.test.ts
git commit -m "feat: upload specified watermark logos"
```

### Task 3: Worker 持久化检测结果

**Files:**
- Modify: `src/worker/router.ts:1360-1442`
- Test: `src/worker/image-routes.test.ts`
- Modify: `src/web/lib/workbench-api.ts`
- Test: `src/web/lib/workbench-api.watermark.test.ts`

- [ ] **Step 1: 写失败回调和映射测试**

结果回调携带：

```http
X-Watermark-Outcome: removed
```

测试 `removed`、`not_found` 可写入，缺失或非法值对自动去水印返回 400；普通图片任务不要求该头。`getTask()` 应把 `watermark_outcome` 映射为 `TaskStep.watermarkOutcome`。

- [ ] **Step 2: 验证测试失败**

Run: `npm test -- --run src/worker/image-routes.test.ts src/web/lib/workbench-api.watermark.test.ts`

Expected: FAIL。

- [ ] **Step 3: 实现结果头验证和字段映射**

在回调更新中加入 `watermark_outcome=?`；自动去水印仅接受：

```ts
const outcome = c.req.header("X-Watermark-Outcome");
if (!['removed', 'not_found'].includes(outcome ?? '')) {
  return c.json({ error: 'watermark-outcome-required' }, 400);
}
```

详情 API 返回步骤字段，前端映射为：

```ts
watermarkOutcome: step.watermark_outcome == null ? null : String(step.watermark_outcome) as "removed" | "not_found",
```

- [ ] **Step 4: 运行测试**

Run: `npm test -- --run src/worker/image-routes.test.ts src/web/lib/workbench-api.watermark.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/worker/router.ts src/worker/image-routes.test.ts src/web/lib/workbench-api.ts src/web/lib/workbench-api.watermark.test.ts
git commit -m "feat: record watermark detection outcomes"
```

### Task 4: 前端每批 Logo 上传体验

**Files:**
- Modify: `src/web/workbench/WatermarkRemovalPage.tsx`
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/web/workbench/types.ts`
- Modify: `src/web/workbench/workbench.css`
- Test: `src/web/workbench/WatermarkRemovalPage.test.tsx`
- Test: `src/web/lib/workbench-api.watermark.test.ts`

- [ ] **Step 1: 写失败组件测试**

断言：没有 Logo 时“开始处理”禁用；选中 Logo 后显示预览与文件名；提交顺序为 create → upload logo → 并发上传源图 → confirm。

```ts
expect(api.uploadWatermarkLogo).toHaveBeenCalledWith("job-1", logo, expect.anything());
expect(api.confirmWatermarkJob).toHaveBeenCalledAfter(api.uploadWatermarkLogo);
```

- [ ] **Step 2: 验证测试失败**

Run: `npm test -- --run src/web/workbench/WatermarkRemovalPage.test.tsx src/web/lib/workbench-api.watermark.test.ts`

Expected: FAIL。

- [ ] **Step 3: 实现 Logo 选择、预览和上传 API**

WorkbenchApi 增加：

```ts
uploadWatermarkLogo(jobId: string, body: Blob, signal?: AbortSignal): Promise<void>
```

请求路径 `/watermark-jobs/{id}/logo`。页面新增单文件输入、`URL.createObjectURL` 预览、10 MiB/类型校验，并在清空或卸载时 revoke URL。

- [ ] **Step 4: 运行组件回归**

Run: `npm test -- --run src/web/workbench/WatermarkRemovalPage.test.tsx src/web/lib/workbench-api.watermark.test.ts src/web/workbench/WorkbenchApp.watermark.test.tsx`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/web/workbench/WatermarkRemovalPage.tsx src/web/lib/workbench-api.ts src/web/workbench/types.ts src/web/workbench/workbench.css src/web/workbench/WatermarkRemovalPage.test.tsx src/web/lib/workbench-api.watermark.test.ts
git commit -m "feat: require a logo for watermark batches"
```

### Task 5: 本地多尺度 Logo 定位与遮罩

**Files:**
- Create: `bridge/watermark_detection.py`
- Create: `bridge/tests/test_watermark_detection.py`

- [ ] **Step 1: 写合成图失败测试**

生成带普通中文样式矩形和半透明 Logo 的合成图，覆盖不同位置、0.6/1.0/1.5 缩放和透明度。期望：

```py
matches = locate_logo(source_bytes, logo_bytes)
self.assertEqual(len(matches), 1)
self.assertGreater(matches[0].confidence, 0.78)
```

无 Logo 图期望空列表；重复 Logo 图期望 NMS 后返回准确数量。

- [ ] **Step 2: 验证测试失败**

Run: `python -m pytest bridge/tests/test_watermark_detection.py -q`

Expected: ERROR/FAIL，模块尚不存在。

- [ ] **Step 3: 实现定位器**

提供稳定接口：

```py
@dataclass(frozen=True)
class LogoMatch:
    x: int
    y: int
    width: int
    height: int
    confidence: float
    mask: bytes

def locate_logo(source: bytes, logo: bytes, *, threshold: float = 0.78) -> list[LogoMatch]: ...
```

使用 `cv2.Canny`、0.5–2.0 多尺度 `cv2.matchTemplate(..., TM_CCOEFF_NORMED)`、IoU NMS；透明 PNG 的 alpha 生成形状遮罩，无 alpha 时使用矩形遮罩并膨胀 2–4 像素。

- [ ] **Step 4: 运行定位测试**

Run: `python -m pytest bridge/tests/test_watermark_detection.py -q`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add bridge/watermark_detection.py bridge/tests/test_watermark_detection.py
git commit -m "feat: locate specified watermark logos"
```

### Task 6: 局部修复与遮罩外像素保护

**Files:**
- Create: `bridge/watermark_repair.py`
- Create: `bridge/tests/test_watermark_repair.py`
- Modify: `bridge/prompts.py`

- [ ] **Step 1: 写失败像素保护测试**

注入一个会改变整个局部图块颜色的 fake repair，并断言合成结果中遮罩外像素逐字节等于源图：

```py
outside = mask == 0
self.assertTrue(np.array_equal(result[outside], source[outside]))
```

同时断言只给 repair 回调传局部 crop，不传整张源图。

- [ ] **Step 2: 验证测试失败**

Run: `python -m pytest bridge/tests/test_watermark_repair.py -q`

Expected: ERROR/FAIL。

- [ ] **Step 3: 实现局部裁剪和遮罩合成**

提供：

```py
def repair_matches(source: bytes, matches: list[LogoMatch], repair_crop: Callable[[bytes], bytes]) -> bytes: ...
```

每个匹配框增加 24–64 像素安全边距，修复 crop 后缩放回 crop 精确尺寸，仅通过 match mask 写回；无匹配不调用回调并原样返回 source bytes。

将提示词收窄为“只修复当前局部图块中遮罩所指的指定 Logo 痕迹，不删除其他文字”。

- [ ] **Step 4: 运行修复测试**

Run: `python -m pytest bridge/tests/test_watermark_repair.py bridge/tests/test_image_preprocessing.py -q`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add bridge/watermark_repair.py bridge/tests/test_watermark_repair.py bridge/prompts.py
git commit -m "feat: repair only matched watermark pixels"
```

### Task 7: Bridge 组合检测、修复与结果回传

**Files:**
- Modify: `bridge/client.py`
- Modify: `bridge/runner.py`
- Modify: `bridge/tests/test_watermark_removal.py`
- Modify: `bridge/tests/test_bridge.py`

- [ ] **Step 1: 写失败处理测试**

测试 claim 必须含 `logoAssetKey`；`not_found` 路径不调用 `render_image`、返回原图并携带头；`removed` 路径只用 crop 调用模型。

```py
client.complete(step_id, result, content_type="image/jpeg", watermark_outcome="not_found")
```

- [ ] **Step 2: 验证测试失败**

Run: `python -m pytest bridge/tests/test_watermark_removal.py bridge/tests/test_bridge.py -q`

Expected: FAIL。

- [ ] **Step 3: 实现 Bridge 组合与回传头**

`BridgeClient.complete` 增加可选参数并验证：

```py
if watermark_outcome:
    headers['X-Watermark-Outcome'] = watermark_outcome
```

runner 下载源图和 Logo，调用 `locate_logo`；无匹配时直接原图回传 `not_found`，有匹配时调用 `repair_matches` 并回传 `removed`。

- [ ] **Step 4: 运行 Bridge 核心回归**

Run: `python -m pytest bridge/tests/test_watermark_removal.py bridge/tests/test_watermark_detection.py bridge/tests/test_watermark_repair.py bridge/tests/test_bridge.py bridge/tests/test_runner_image_routing.py bridge/tests/test_task6.py -q`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add bridge/client.py bridge/runner.py bridge/tests/test_watermark_removal.py bridge/tests/test_bridge.py
git commit -m "feat: process only specified watermark logos"
```

### Task 8: 结果状态与买家秀隔离

**Files:**
- Modify: `src/worker/router.ts:1237-1376`
- Modify: `src/web/workbench/TaskCenter.tsx`
- Test: `src/worker/scene-review-routes.test.ts`
- Test: `src/web/workbench/TaskCenter.scene-review.test.tsx`
- Test: `src/web/workbench/TaskCenter.test.tsx`

- [ ] **Step 1: 写失败隔离测试**

自动去水印详情 `sceneReviews` 必须为空；评价 PATCH/regenerate 返回 409 `buyer-review-not-supported`；UI 不渲染买家秀编辑区，下载输入没有 TXT。批量替换断言保持相反行为。

- [ ] **Step 2: 验证测试失败**

Run: `npm test -- --run src/worker/scene-review-routes.test.ts src/web/workbench/TaskCenter.scene-review.test.tsx`

Expected: FAIL。

- [ ] **Step 3: 实现任务类型能力开关和状态标签**

Worker 使用：

```ts
const supportsBuyerReview = (job: Record<string, unknown>) =>
  job.task_type === "sofa_pipeline" && job.workflow_type !== "watermark_removal";
```

TaskCenter 只对 `detail.taskType === "sofa_pipeline"` 传 `sceneReviews` 和渲染编辑区。自动去水印结果显示 `已去除指定 Logo` 或 `未发现指定 Logo`。

- [ ] **Step 4: 运行相关回归**

Run: `npm test -- --run src/worker/scene-review-routes.test.ts src/web/workbench/TaskCenter.scene-review.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/lib/stream-download.scene-review.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add src/worker/router.ts src/web/workbench/TaskCenter.tsx src/worker/scene-review-routes.test.ts src/web/workbench/TaskCenter.scene-review.test.tsx src/web/workbench/TaskCenter.test.tsx
git commit -m "fix: isolate watermark results from buyer reviews"
```

### Task 9: 全量验证、备份、迁移和部署

**Files:**
- Verify: all changed files
- Preserve: `backups/`

- [ ] **Step 1: 完整本地验证**

Run:

```bash
npm test
npm run typecheck
npm run build
python -m pytest bridge/tests -q --ignore=bridge/tests/test_startup_route_config.py
python -m pytest bridge/tests/test_startup_route_config.py -q -k "not environment_scope_is_visible_to_child_and_restores_present_or_absent_values"
```

Expected: 前端、构建、类型检查和所有可执行 Python 测试通过；已知 Windows `WinError 206` 用例单独排除并如实报告。

- [ ] **Step 2: 等待现有去水印任务到达终态**

只读查询线上当前 `watermark_removal` 任务；若仍有 claimed/pending，保持旧 bridge 运行并等待，不在处理中切换协议。

- [ ] **Step 3: 备份并应用 D1 迁移**

Run:

```bash
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
npx wrangler d1 export changyicn-sofa-pipeline --remote --output "backups/d1-before-specified-logo-$stamp.sql" --skip-confirmation
npx wrangler d1 migrations apply changyicn-sofa-pipeline --remote
```

Expected: 备份非空，只有 `0014_specified_watermark_logo.sql` 待应用。

- [ ] **Step 4: 部署 Worker/前端并重启 bridge**

Run:

```bash
npx wrangler deploy --dry-run
npx wrangler deploy
```

精确重启 `Changyi-ImageBridge` 计划任务，确认只有一个 `python -u -m bridge.runner` 进程。

- [ ] **Step 5: 线上冒烟**

验证 `/api/health` 200、bridge 心跳小于 20 秒、Logo 缺失确认被拒绝、授权测试任务能得到 `removed` 或 `not_found`。不自动重试没有 Logo 的历史任务，不删除历史结果。
