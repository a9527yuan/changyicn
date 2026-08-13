# V2 图片优先工作台改版 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把现有生产工作台改为顶部导航、图片优先的 V2 布局，并允许用户在任何任务状态下继续上传下一批。

**Architecture:** 保留现有 React 页面、`WorkbenchApi`、D1、KV 和本地桥接协议，只调整应用壳与任务详情。新批次上传层直接复用 `WashStudio` 和 IndexedDB 草稿存储；任务画廊通过现有 `fetchResult(jobId, stepId)` 读取真实 Blob，并在切换任务或卸载时释放 Object URL。

**Tech Stack:** React, TypeScript, Vitest, Testing Library, Vite, Cloudflare Workers, Wrangler.

---

## 文件结构

- Create: `src/web/workbench/TaskResultGallery.tsx`：当前任务真实结果大图、缩略图切换和 Blob 生命周期。
- Create: `src/web/workbench/TaskResultGallery.test.tsx`：结果加载、切换、失败与资源释放测试。
- Modify: `src/web/workbench/WorkbenchApp.tsx`：顶部导航、继续上传下一批上传层、路由与现有任务隔离。
- Modify: `src/web/workbench/WorkbenchApp.test.tsx`：无旧品牌区、上传层开关和新任务跳转测试。
- Modify: `src/web/workbench/TaskCenter.tsx`：接入真实画廊，保留现有任务轮询与控制。
- Modify: `src/web/workbench/TaskCenter.test.tsx`：真实成功结果进入画廊，失败步骤留在动态区。
- Modify: `src/web/workbench/workbench.css`：实现 V2 顶部导航、图片优先详情、右侧动态栏和响应式上传层。

### Task 1: 顶部导航与继续上传层

**Files:**
- Modify: `src/web/workbench/WorkbenchApp.test.tsx`
- Modify: `src/web/workbench/WorkbenchApp.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
it("uses the horizontal V2 shell and opens a new independent batch composer", async () => {
  render(<WorkbenchApp />);
  expect(await screen.findByRole("navigation", { name: "主导航" })).toBeInTheDocument();
  expect(screen.queryByText("CREATIVE WORKBENCH")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "继续上传下一批" }));
  expect(screen.getByRole("dialog", { name: "继续上传下一批" })).toBeInTheDocument();
  expect(screen.getByText("当前任务继续在后台运行，已有结果不会消失。")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "关闭继续上传" }));
  expect(screen.queryByRole("dialog", { name: "继续上传下一批" })).not.toBeInTheDocument();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```powershell
npx vitest run src/web/workbench/WorkbenchApp.test.tsx
```

Expected: FAIL，页面仍有 `CREATIVE WORKBENCH`，且没有“继续上传下一批”对话框。

- [ ] **Step 3: 实现 V2 应用壳**

`WorkbenchShell` 增加 `batchComposerOpen` 状态，把 `<aside>` 替换为顶部应用栏：

```tsx
const [batchComposerOpen, setBatchComposerOpen] = useState(false);

<header className="v2-appbar">
  <nav className="primary-nav" aria-label="主导航">
    {navItems.map((item) => (
      <button key={item.page} type="button" aria-current={route.page === item.page ? "page" : undefined} onClick={() => goTo(item.page)}>
        {item.label}
      </button>
    ))}
  </nav>
  <div className="appbar-actions">
    <button type="button" className="continue-upload" onClick={() => setBatchComposerOpen(true)}>继续上传下一批</button>
    <button type="button" className="quiet-action" onClick={() => void logout()}>退出登录</button>
  </div>
</header>
```

上传层复用真实 `WashStudio`：

```tsx
{batchComposerOpen ? (
  <div className="batch-composer-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) setBatchComposerOpen(false);
  }}>
    <section className="batch-composer-dialog" role="dialog" aria-modal="true" aria-label="继续上传下一批">
      <header>
        <div><h2>继续上传下一批</h2><p>当前任务继续在后台运行，已有结果不会消失。</p></div>
        <button type="button" aria-label="关闭继续上传" onClick={() => setBatchComposerOpen(false)}>×</button>
      </header>
      <div className="batch-composer-message">拖入新的主产品图和场景图。预检完成并确认后，才会创建独立的新任务。</div>
      <WashStudio api={api} draftStore={localDraftStore} onOpenTask={(id) => {
        setBatchComposerOpen(false);
        commitRoute({ page: "tasks", taskId: id });
      }} />
    </section>
  </div>
) : null}
```

同时监听 `Escape` 关闭上传层，打开时阻止背景滚动，关闭时恢复。

- [ ] **Step 4: 运行测试确认通过**

Run:

```powershell
npx vitest run src/web/workbench/WorkbenchApp.test.tsx
```

Expected: PASS。

- [ ] **Step 5: 提交**

```powershell
git add src/web/workbench/WorkbenchApp.tsx src/web/workbench/WorkbenchApp.test.tsx
git commit -m "feat: add v2 navigation and next batch composer"
```

### Task 2: 当前任务真实结果画廊

**Files:**
- Create: `src/web/workbench/TaskResultGallery.tsx`
- Create: `src/web/workbench/TaskResultGallery.test.tsx`
- Modify: `src/web/workbench/TaskCenter.tsx`
- Modify: `src/web/workbench/TaskCenter.test.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
it("loads the selected succeeded output and releases its object URL", async () => {
  const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:front");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  const { unmount } = render(<TaskResultGallery api={api} jobId="job-1" steps={[
    { id: "front", outputName: "001_01_正面.png", kind: "front", status: "succeeded", error: null, downloadable: true },
  ]} />);
  expect(await screen.findByRole("img", { name: "001_01_正面.png" })).toHaveAttribute("src", "blob:front");
  expect(api.fetchResult).toHaveBeenCalledWith("job-1", "front", expect.any(AbortSignal));
  unmount();
  expect(create).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith("blob:front");
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```powershell
npx vitest run src/web/workbench/TaskResultGallery.test.tsx
```

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现真实结果画廊**

组件只接收真实成功且可下载的步骤。默认选择最后一个成功结果；选择变化时中止旧请求、读取 Blob、建立 Object URL；任务变化或卸载时撤销 URL。加载失败显示“预览加载失败”和“重新加载”，不调用生成接口。

```tsx
export function TaskResultGallery({ api, jobId, steps }: Props) {
  const outputs = steps.filter((step) => step.status === "succeeded" && step.downloadable);
  const [selectedId, setSelectedId] = useState(outputs.at(-1)?.id ?? "");
  const [preview, setPreview] = useState<Preview>({ state: "idle" });
  useEffect(() => {
    const selected = outputs.find((step) => step.id === selectedId) ?? outputs.at(-1);
    if (!selected) { setPreview({ state: "idle" }); return; }
    const controller = new AbortController();
    let objectUrl = "";
    setPreview({ state: "loading" });
    void api.fetchResult(jobId, selected.id, controller.signal).then((blob) => {
      objectUrl = URL.createObjectURL(blob);
      setPreview({ state: "ready", url: objectUrl, alt: selected.outputName });
    }).catch((error) => {
      if (!(error instanceof DOMException && error.name === "AbortError")) setPreview({ state: "error" });
    });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [api, jobId, selectedId, outputs.map((step) => step.id).join("|")]);
  return /* 大图、加载/失败状态和成功结果缩略条 */;
}
```

`TaskCenterApi` 增加：

```ts
fetchResult(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob>;
```

任务详情调整为 `task-live-layout`：左侧 `TaskResultGallery`，右侧保留真实状态、任务控制与步骤动态；没有成功图片时显示等待状态。

- [ ] **Step 4: 运行定向测试**

Run:

```powershell
npx vitest run src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskCenter.test.tsx
```

Expected: PASS。

- [ ] **Step 5: 提交**

```powershell
git add src/web/workbench/TaskResultGallery.tsx src/web/workbench/TaskResultGallery.test.tsx src/web/workbench/TaskCenter.tsx src/web/workbench/TaskCenter.test.tsx
git commit -m "feat: show live task results in image-first gallery"
```

### Task 3: V2 视觉系统与响应式布局

**Files:**
- Modify: `src/web/workbench/workbench.css`
- Modify: `src/web/workbench/WorkbenchApp.test.tsx`

- [ ] **Step 1: 增加结构回归断言**

```tsx
expect(document.querySelector(".workbench-sidebar")).not.toBeInTheDocument();
expect(document.querySelector(".v2-appbar")).toBeInTheDocument();
expect(document.querySelector(".workbench-main")).toBeInTheDocument();
```

- [ ] **Step 2: 实现视觉系统**

在 `workbench.css` 中使用以下生产令牌并替换旧壳布局：

```css
:root {
  --v2-ink: #1c2422;
  --v2-muted: #737b78;
  --v2-paper: #f1f2ed;
  --v2-surface: #fbfbf8;
  --v2-line: #d9ddd7;
  --v2-green: #1b766b;
  --v2-danger: #a34f47;
}
.workbench-shell { min-height: 100vh; background: var(--v2-paper); color: var(--v2-ink); }
.v2-appbar { position: sticky; top: 0; z-index: 30; display: flex; align-items: center; justify-content: space-between; min-height: 68px; padding: 0 clamp(18px, 4vw, 64px); border-bottom: 1px solid var(--v2-line); background: rgba(251,251,248,.94); backdrop-filter: blur(18px); }
.workbench-frame { min-width: 0; }
.workbench-main { width: min(1480px, calc(100% - 36px)); margin: 0 auto; padding: 30px 0 48px; }
.task-live-layout { display: grid; grid-template-columns: minmax(0,1.65fr) minmax(320px,.65fr); overflow: hidden; border: 1px solid var(--v2-line); background: var(--v2-surface); }
.batch-composer-backdrop { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; padding: 24px; background: rgba(22,28,27,.48); backdrop-filter: blur(10px); }
.batch-composer-dialog { width: min(980px,100%); max-height: calc(100vh - 48px); overflow: auto; border-radius: 22px; background: var(--v2-surface); box-shadow: 0 32px 110px rgba(22,29,27,.28); }
@media (max-width: 900px) {
  .v2-appbar { align-items: stretch; flex-direction: column; padding: 12px 16px; }
  .primary-nav { overflow-x: auto; }
  .task-live-layout { grid-template-columns: 1fr; }
  .workbench-main { width: min(100% - 24px,1480px); }
}
```

删除或覆盖不再使用的 `.workbench-sidebar`、`.sidebar-brand` 和旧双栏壳样式，保留现有表单、结果库、设置和登录页面所需选择器。为键盘焦点、`prefers-reduced-motion`、窄屏按钮和上传层滚动补齐样式。

- [ ] **Step 3: 运行前端测试与构建**

Run:

```powershell
npx vitest run src/web/workbench/WorkbenchApp.test.tsx src/web/workbench/TaskCenter.test.tsx src/web/workbench/TaskResultGallery.test.tsx
npm run typecheck
npm run build
```

Expected: 全部退出码 0。

- [ ] **Step 4: 提交**

```powershell
git add src/web/workbench/workbench.css src/web/workbench/WorkbenchApp.test.tsx
git commit -m "style: ship the image-first v2 workbench"
```

### Task 4: 完整回归、Cloudflare 发布与线上验证

**Files:**
- Verify: `src/web`
- Verify: `src/worker`
- Verify: `wrangler.jsonc`

- [ ] **Step 1: 运行完整验证**

Run:

```powershell
npm test
npm run typecheck
npm run build
python -m unittest discover -s bridge -p "test_*.py"
```

Expected: 全部退出码 0；若 Python 测试生成 `__pycache__`，不得把二进制缓存加入提交。

- [ ] **Step 2: 检查发布差异**

Run:

```powershell
git status --short
git diff --check HEAD
rg -n "CREATIVE WORKBENCH|预览示意|<b>16</b> 失败" src/web
```

Expected: 只有本次源代码变更和既有未跟踪预览文件；源码扫描无输出。

- [ ] **Step 3: 发布 Cloudflare**

Run:

```powershell
npx wrangler deploy
```

Expected: 部署成功，自定义域名仍为 `app.changyicn.com`。

- [ ] **Step 4: 线上烟雾验证**

验证：

```text
GET https://app.changyicn.com/ -> 200
错误密码登录 -> 401
正确会话 -> 顶部导航、任务中心、真实计数、结果可见
点击“继续上传下一批” -> 打开真实 WashStudio
关闭上传层 -> 原任务与结果仍在
```

只创建本地草稿并打开上传层，不点击“确认执行”，不调用图片接口。

- [ ] **Step 5: 记录发布提交**

```powershell
git status --short
git log -4 --oneline
```

Expected: 本次三个功能提交和规格/计划提交可追溯；不提交 `__pycache__` 与 `.superpowers` 预览目录。
