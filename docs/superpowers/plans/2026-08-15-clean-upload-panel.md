# 精简上传面板实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将上传页改成已确认的 A 方案，只保留四类评价选择和三类图片上传，并让任务中心以创建日期时间代替任务名称。

**Architecture:** 保留现有任务提交协议和 D1 评价数据，只在前端移除公开输入与 TXT 上传入口。上传页使用隐藏的原生文件输入维持既有选择逻辑，外层改成自定义可访问卡片；任务中心集中使用一个确定性的创建时间标签函数，所有可见标题和无障碍名称共用同一标签。

**Tech Stack:** React、TypeScript、Vitest、Testing Library、Vite、Cloudflare Workers/Wrangler。

---

### Task 1: 精简评价模板选择器

**Files:**
- Create: `src/web/workbench/BuyerReviewTemplatePicker.test.tsx`
- Modify: `src/web/workbench/BuyerReviewTemplatePicker.tsx`

- [ ] **Step 1: 写入失败测试**

创建组件测试，证明四类评价仍可选择，同时 TXT 上传入口已经不存在：

```tsx
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuyerReviewTemplatePicker } from "./BuyerReviewTemplatePicker";

afterEach(cleanup);

describe("BuyerReviewTemplatePicker", () => {
  it("shows four review cards and no longer exposes a TXT uploader", () => {
    const onChange = vi.fn();
    render(<BuyerReviewTemplatePicker value="general" onChange={onChange} />);

    expect(screen.getAllByRole("radio")).toHaveLength(4);
    expect(screen.getByRole("radio", { name: "通用" })).toBeChecked();
    expect(screen.getByText("使用已导入的私有评价库")).toBeInTheDocument();
    expect(screen.queryByLabelText("上传通用评价 TXT")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "布艺" }));
    expect(onChange).toHaveBeenCalledWith("fabric");
  });

  it("disables every review card while the upload contract is locked", () => {
    render(<BuyerReviewTemplatePicker value="leather" onChange={vi.fn()} disabled />);
    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
  });
});
```

- [ ] **Step 2: 运行测试并确认 RED**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/BuyerReviewTemplatePicker.test.tsx
```

Expected: FAIL，因为旧组件仍要求 `onSaveGeneralTemplate`，并仍渲染“上传通用评价 TXT”。

- [ ] **Step 3: 最小化组件接口和结构**

删除 `useState`、`readUtf8`、`importTemplate` 与 `onSaveGeneralTemplate`，保留四类单选卡。通用说明改为私有评价库，其余三类说明分类重点：

```tsx
import type { ReviewTemplateType } from "../../shared/buyer-review";

const OPTIONS: Array<{ value: ReviewTemplateType; label: string; hint: string }> = [
  { value: "general", label: "通用", hint: "使用已导入的私有评价库" },
  { value: "fabric", label: "布艺", hint: "柔和观感与温馨氛围" },
  { value: "functional", label: "功能", hint: "结构、调节与承托表现" },
  { value: "leather", label: "皮艺", hint: "利落轮廓与光泽质感" },
];

export function BuyerReviewTemplatePicker({
  value,
  onChange,
  disabled = false,
}: {
  value: ReviewTemplateType;
  onChange(value: ReviewTemplateType): void;
  disabled?: boolean;
}) {
  return <fieldset className="buyer-review-template-picker" disabled={disabled}>
    <legend>买家秀评价模板</legend>
    <div className="buyer-review-template-options">
      {OPTIONS.map((option) => <label
        className={value === option.value ? "is-active" : undefined}
        key={option.value}
      >
        <input
          type="radio"
          aria-label={option.label}
          name="buyer-review-template"
          value={option.value}
          checked={value === option.value}
          onChange={() => onChange(option.value)}
        />
        <span className="buyer-review-template-copy">
          <b>{option.label}</b>
          <small>{option.hint}</small>
        </span>
        <span className="buyer-review-template-dot" aria-hidden="true" />
      </label>)}
    </div>
  </fieldset>;
}
```

- [ ] **Step 4: 运行测试并确认 GREEN**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/BuyerReviewTemplatePicker.test.tsx
```

Expected: 2 tests PASS。

- [ ] **Step 5: 提交评价选择器**

```powershell
git add src/web/workbench/BuyerReviewTemplatePicker.tsx src/web/workbench/BuyerReviewTemplatePicker.test.tsx
git commit -m "refactor: simplify buyer review picker"
```

### Task 2: 将上传页改成 A 方案工作台

**Files:**
- Modify: `src/web/workbench/WashStudio.test.tsx`
- Modify: `src/web/workbench/WashStudio.tsx`
- Modify: `src/web/workbench/workbench.css`

- [ ] **Step 1: 写入失败测试**

在 `describe("WashStudio")` 中增加一个布局契约测试：

```tsx
it("shows only review choices and the three image pickers in the first panel", () => {
  render(<WashStudio api={apiMock()} draftStore={memoryStore()} inspectImage={inspectImage} />);

  expect(screen.queryByLabelText("任务名称")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("补充要求")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("上传通用评价 TXT")).not.toBeInTheDocument();
  expect(screen.getByRole("group", { name: "买家秀评价模板" })).toBeInTheDocument();
  expect(screen.getByLabelText("选择主产品图片")).toHaveAttribute("type", "file");
  expect(screen.getByLabelText("选择结构参考图")).toHaveAttribute("type", "file");
  expect(screen.getByLabelText("选择场景图片")).toHaveAttribute("type", "file");
  expect(screen.getByText("主产品")).toBeInTheDocument();
  expect(screen.getByText("结构参考")).toBeInTheDocument();
  expect(screen.getByText("场景图片")).toBeInTheDocument();
});
```

把现有上传并发测试中对“任务名称”和“补充要求”的 `fireEvent.change` 删除，并将提交契约断言改为：

```tsx
expect(api.createBatchJob).toHaveBeenCalledWith(expect.objectContaining({
  displayName: "批量任务",
  customInstructions: "",
  reviewTemplateType: "fabric",
}), expect.any(AbortSignal));
```

- [ ] **Step 2: 运行测试并确认 RED**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/WashStudio.test.tsx src/web/workbench/BuyerReviewTemplatePicker.test.tsx
```

Expected: FAIL，因为旧上传页仍显示两个输入框、传入 TXT 保存回调，并提交草稿中的名称与补充要求。

- [ ] **Step 3: 固定不可见兼容字段并移除输入依赖**

在 `WashStudio.tsx` 中保留 API 兼容但不让旧草稿影响新任务：

```tsx
const INTERNAL_BATCH_NAME = "批量任务";

function emptyDraft(): WashDraft {
  return {
    id: "active",
    schemaVersion: DRAFT_SCHEMA_VERSION,
    displayName: INTERNAL_BATCH_NAME,
    customInstructions: "",
    reviewTemplateType: "general",
    submitKey: freshSubmitKey(),
    confirmed: false,
    updatedAt: Date.now(),
    product: null,
    supports: [],
    scenes: [],
  };
}
```

`canScan` 不再检查隐藏字段：

```tsx
const canScan = ready
  && !contractLocked
  && !!draft.product
  && selectedScenes.length >= 1
  && selectedScenes.length <= 100
  && !!model.trim()
  && duplicateNames.size === 0
  && hashConflicts.length === 0
  && !busy;
```

创建任务时强制使用兼容占位和值为空的补充要求：

```tsx
displayName: INTERNAL_BATCH_NAME,
customInstructions: "",
```

同时从 `WashStudioApi` 删除仅供公开上传入口使用的可选 `saveGeneralReviewTemplate`；`WorkbenchApi.saveGeneralReviewTemplate` 和 Worker 管理路由保留，不删除私有 D1 数据。

- [ ] **Step 4: 替换“产品与规则”的 JSX**

删除 `.wash-field-grid`、字数错误提示与 `onSaveGeneralTemplate`。评价区后紧接三张自定义上传卡，原生文件输入保留但视觉隐藏：

```tsx
<BuyerReviewTemplatePicker
  value={draft.reviewTemplateType ?? "general"}
  disabled={contractLocked}
  onChange={(reviewTemplateType) => edit((current) => ({ ...current, reviewTemplateType }))}
/>
<div className="wash-input-divider" />
<div className="wash-input-section-heading">
  <h3>准备图片</h3>
  <span>主产品 1 · 结构参考 0–4 · 场景 1–100</span>
</div>
<div className="wash-pickers">
  <label className="wash-picker is-primary">
    <span className="wash-picker-top"><span className="wash-picker-icon">＋</span><small>必须</small></span>
    <b>主产品</b><span>选择 1 张产品原图</span><strong>选择主产品</strong>
    <input className="visually-hidden" aria-label="选择主产品图片" type="file" disabled={contractLocked} accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" onChange={(event) => {
      const input = event.currentTarget;
      void chooseProduct(input.files).finally(() => { input.value = ""; });
    }} />
  </label>
  <label className="wash-picker">
    <span className="wash-picker-top"><span className="wash-picker-icon">⌘</span><small>可选 · 0–4 张</small></span>
    <b>结构参考</b><span>补充结构和角度参考</span><strong>添加参考图</strong>
    <input className="visually-hidden" aria-label="选择结构参考图" type="file" multiple disabled={contractLocked} accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" onChange={(event) => {
      const input = event.currentTarget;
      void chooseMany("supports", input.files).finally(() => { input.value = ""; });
    }} />
  </label>
  <label className="wash-picker is-primary">
    <span className="wash-picker-top"><span className="wash-picker-icon">▦</span><small>1–100 张</small></span>
    <b>场景图片</b><span>选择需要批量处理的场景</span><strong>选择场景图片</strong>
    <input className="visually-hidden" aria-label="选择场景图片" type="file" multiple disabled={contractLocked} accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp" onChange={(event) => {
      const input = event.currentTarget;
      void chooseMany("scenes", input.files).finally(() => { input.value = ""; });
    }} />
  </label>
</div>
```

三个 `onChange` 只负责把文件交给现有 `chooseProduct` / `chooseMany`，不可改动这两个函数内部的文件校验、去重和草稿保存流程。

- [ ] **Step 5: 实现 A 方案样式**

删除未使用的 `.wash-field-grid` 规则，新增评价卡、分隔线、上传轨道、上传按钮和焦点态。核心断点如下：

```css
.buyer-review-template-picker { margin: 0; padding: 0; border: 0; }
.buyer-review-template-picker legend { margin-bottom: 10px; color: #25362e; font-size: 14px; font-weight: 800; }
.buyer-review-template-options { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 9px; }
.buyer-review-template-options label { position: relative; min-width: 0; padding: 14px; border: 1px solid var(--workbench-line); border-radius: 12px; background: #fff; cursor: pointer; }
.buyer-review-template-options label.is-active { border-color: #73a58d; background: #eef7f1; box-shadow: inset 0 0 0 1px #73a58d; }
.buyer-review-template-options label:focus-within { outline: 3px solid rgba(29, 90, 66, .14); outline-offset: 2px; }
.buyer-review-template-options input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.buyer-review-template-copy { display: grid; gap: 4px; padding-right: 24px; }
.buyer-review-template-copy small { color: var(--workbench-muted); font-size: 10px; line-height: 1.45; }
.buyer-review-template-dot { position: absolute; top: 13px; right: 13px; width: 15px; height: 15px; border: 2px solid #a5b3ab; border-radius: 50%; }
.buyer-review-template-options label.is-active .buyer-review-template-dot { border-color: var(--workbench-green); background: var(--workbench-green); box-shadow: inset 0 0 0 3px #eef7f1; }
.wash-input-divider { height: 1px; margin: 22px 0; background: #edf1ee; }
.wash-input-section-heading { display: flex; align-items: end; justify-content: space-between; margin-bottom: 10px; }
.wash-input-section-heading h3 { margin: 0; font-size: 14px; }
.wash-input-section-heading span { color: var(--workbench-muted); font-size: 10px; }
.wash-pickers { position: relative; grid-template-columns: 1.08fr .92fr 1.08fr; gap: 11px; margin-top: 0; }
.wash-picker { min-height: 148px; place-content: stretch; justify-items: stretch; padding: 17px; text-align: left; }
.wash-picker.is-primary { border-style: solid; border-color: #91b3a2; background: #f1f8f4; }
.wash-picker-top { display: flex; align-items: center; justify-content: space-between; margin: 0 0 12px; }
.wash-picker-icon { display: grid; width: 36px; height: 36px; place-items: center; border-radius: 10px; background: #e3eee7; color: var(--workbench-green); font-size: 18px; font-weight: 900; }
.wash-picker > strong { justify-self: start; margin-top: auto; padding: 8px 12px; border-radius: 8px; color: #fff; background: var(--workbench-green); font-size: 10px; }
.wash-picker:not(.is-primary) > strong { border: 1px solid #cbd9d1; color: var(--workbench-green); background: #edf3ef; }
@media (max-width: 760px) {
  .buyer-review-template-options { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .wash-input-section-heading { align-items: flex-start; flex-direction: column; gap: 4px; }
  .wash-pickers { grid-template-columns: 1fr; }
}
```

将样式放在 `workbench.css` 后置覆盖区域，或删除前置冲突规则后只保留一套权威选择器；不得让旧 `.wash-picker input` 重新显示隐藏文件控件。

- [ ] **Step 6: 运行测试并确认 GREEN**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/BuyerReviewTemplatePicker.test.tsx src/web/workbench/WashStudio.test.tsx
```

Expected: 新测试和现有 WashStudio 测试全部 PASS。

- [ ] **Step 7: 提交上传工作台**

```powershell
git add src/web/workbench/WashStudio.tsx src/web/workbench/WashStudio.test.tsx src/web/workbench/workbench.css
git commit -m "feat: simplify batch upload workspace"
```

### Task 3: 任务中心只显示创建日期和时间

**Files:**
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/TaskCenter.test.tsx`
- Modify: `src/web/workbench/TaskCenter.scene-review.test.tsx`

- [ ] **Step 1: 写入日期标签失败测试**

在 `TaskCenter.test.tsx` 新增独立测试，并给两条任务不同的 `createdAt`：

```tsx
it("uses created date and time instead of display names across task navigation", async () => {
  const rows = [
    summary({ id: "job-1", displayName: "不应显示的旧名称", createdAt: "2026-07-24T08:00:00.000Z" }),
    summary({ id: "job-2", displayName: "另一个旧名称", createdAt: "2026-07-25T09:30:00.000Z" }),
  ];
  const api = {
    getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
    listTasks: vi.fn().mockResolvedValue(rows),
    getTask: vi.fn().mockResolvedValue(detail()),
    controlJob: vi.fn(),
    retryStep: vi.fn(),
  };

  render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

  expect(await screen.findByRole("button", { name: /2026\/07\/24 16:00/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /2026\/07\/25 17:30/ })).toBeInTheDocument();
  expect(screen.queryByText("不应显示的旧名称")).not.toBeInTheDocument();
  expect(screen.getByLabelText("搜索任务")).toHaveAttribute("placeholder", "日期或任务 ID");
});
```

测试固定使用 `Asia/Shanghai`，避免执行环境改变小时数。

- [ ] **Step 2: 运行测试并确认 RED**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskCenter.scene-review.test.tsx
```

Expected: FAIL，因为列表、详情标题、无障碍名称和搜索仍依赖 `displayName`。

- [ ] **Step 3: 增加唯一日期时间标签函数**

在 `TaskCenter.tsx` 增加：

```tsx
const taskCreatedAtFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatTaskCreatedAt(value: string): string {
  const parts = new Map(taskCreatedAtFormatter.formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  return `${parts.get("year")}/${parts.get("month")}/${parts.get("day")} ${parts.get("hour")}:${parts.get("minute")}`;
}
```

在 `visibleTasks` 过滤器中以 `formatTaskCreatedAt(task.createdAt)` 和任务 ID 搜索，不再搜索隐藏名称；输入框提示改成“日期或任务 ID”。

- [ ] **Step 4: 替换任务列表和详情可见名称**

在列表映射中先计算 `const taskLabel = formatTaskCreatedAt(task.createdAt)`，并统一用于：

```tsx
aria-label={`选择任务 ${taskLabel}`}
aria-label={`${taskLabel}，${statusLabel(task.status)}`}
<b>{taskLabel}</b>
aria-label={`${taskLabel}进度`}
```

详情标题使用当前摘要的创建时间；摘要尚未返回时显示“任务详情”，不回退到旧 `displayName`：

```tsx
const selectedTaskLabel = selectedSummary ? formatTaskCreatedAt(selectedSummary.createdAt) : "任务详情";
// ...
<h2>{selectedTaskLabel}</h2>
```

传给 `TaskResultGallery` 的 `taskName` 也使用 `selectedTaskLabel`，使下载目录与界面一致。更新 `TaskCenter.test.tsx` 和 `TaskCenter.scene-review.test.tsx` 中依赖“客厅批次”等旧名称的按钮、标题、复选框和删除断言，改用每条夹具的创建日期标签；测试中的业务行为和断言数量保持不变。

- [ ] **Step 5: 运行测试并确认 GREEN**

Run:

```powershell
npm.cmd test -- --run src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskCenter.scene-review.test.tsx
```

Expected: 两个文件全部 PASS。

- [ ] **Step 6: 提交任务日期标签**

```powershell
git add src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskCenter.scene-review.test.tsx
git commit -m "feat: label tasks by creation time"
```

### Task 4: 回归、视觉检查与部署

**Files:**
- Verify only; no planned source edits.

- [ ] **Step 1: 运行聚焦测试**

```powershell
npm.cmd test -- --run src/web/workbench/BuyerReviewTemplatePicker.test.tsx src/web/workbench/WashStudio.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskCenter.scene-review.test.tsx
```

Expected: 4 files 全部 PASS。

- [ ] **Step 2: 运行类型检查与全量测试**

```powershell
npm.cmd run typecheck
npm.cmd test -- --run
```

Expected: typecheck exit 0；全部 Vitest PASS。

- [ ] **Step 3: 运行 Python Bridge 回归**

```powershell
python -m pytest bridge -q
```

Expected: 全部 Bridge 测试 PASS，三账号并发逻辑无回归。

- [ ] **Step 4: 构建并检查 Cloudflare 包**

```powershell
npm.cmd run build
npx.cmd wrangler deploy --dry-run --keep-vars
```

Expected: build exit 0；dry-run 正确列出 `ASSETS_KV`、`DB`、`AI`、`STATIC_ASSETS` 绑定。

- [ ] **Step 5: 视觉检查桌面与窄屏**

启动本地 Vite：

```powershell
npm.cmd run dev -- --host 127.0.0.1
```

检查桌面 1440×900 与窄屏 390×844：四类评价卡无溢出，三类上传卡顺序正确，键盘 Tab 可看到焦点，原生文件控件不外露，已选图片和锁定草稿仍能显示。

- [ ] **Step 6: 请求代码复审并处理 Critical/Important**

复审范围从 `f537385` 到当前 HEAD，重点检查：公开 TXT 入口确实删除但 D1 数据未删、旧草稿隐藏字段不会影响新提交、日期时间标签不会破坏删除/搜索/下载、CSS 无冲突。

- [ ] **Step 7: 部署并验证线上健康状态**

```powershell
npx.cmd wrangler deploy --keep-vars
```

然后检查：

```powershell
Invoke-WebRequest -UseBasicParsing -Uri "https://app.changyicn.com/api/health"
```

Expected: 新 Cloudflare Version ID；健康接口 HTTP 200 且返回 `{"ok":true,"service":"changyicn-sofa-pipeline"}`。

- [ ] **Step 8: GitHub 公开推送保持单独授权**

先运行跟踪树凭据扫描并确认私有评价正文、Cloudflare 账号和三个反代账号均未进入 Git。只有用户明确回复“确认公开推送”后，才执行：

```powershell
git push github HEAD:main
```

不得把未跟踪的 `__pycache__`、`tsconfig.tsbuildinfo`、本地视觉预览或私有导入文件加入提交。
