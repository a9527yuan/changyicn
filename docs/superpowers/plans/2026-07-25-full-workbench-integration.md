# 畅易图片工作台完整接入 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用新版工作台完整替换 `app.changyicn.com` 前端，同时保留现有 Cloudflare Worker、D1、KV、本地桥接、355条任务和结果数据。

**Architecture:** 继续以现有 Vite + React 单页应用和 Hono Cloudflare Worker 为唯一生产应用。新增安全 Cookie 会话、批量任务补充元数据和结构参考图契约；前端以共享 API 客户端、认证上下文、任务数据层和预览队列连接全部真实页面。所有数据库变化均为增量迁移，原请求头认证和桥接路径继续兼容。

**Tech Stack:** TypeScript, React, Vite, Vitest, Testing Library, Hono, Cloudflare Workers, D1, KV, Wrangler, Python bridge, fflate.

---

## 文件结构

### 新建

- `migrations/0008_unified_web_session_and_batch_metadata.sql`：网页登录会话、提交幂等、补充要求和结构参考图元数据。
- `src/worker/auth-session.ts`：Cookie解析、随机会话令牌、哈希、创建、验证、撤销。
- `src/worker/auth-session.test.ts`：会话Cookie和失效行为。
- `src/web/lib/workbench-api.ts`：仅使用Cookie的新版前端 API 客户端和错误类型。
- `src/web/lib/workbench-api.test.ts`：请求路径、方法和错误翻译。
- `src/web/lib/preview-queue.ts`：稳定的四并发预览队列。
- `src/web/lib/preview-queue.test.ts`：并发、去重、取消和显式重试。
- `src/web/lib/stream-download.ts`：单图、分组ZIP和批次增量下载。
- `src/web/lib/stream-download.test.ts`：固定命名、顺序和无File System Access回退。
- `src/web/workbench/AuthProvider.tsx`：统一登录、Cookie会话恢复和退出。
- `src/web/workbench/AuthProvider.test.tsx`：恢复、错误密码、退出和401。
- `src/web/workbench/WorkbenchApp.tsx`：新版唯一根应用、导航和共享选择状态。
- `src/web/workbench/WorkbenchApp.test.tsx`：根入口、真实导航和 `/live` 重定向。
- `src/web/workbench/DashboardPage.tsx`：真实首页统计与最近任务。
- `src/web/workbench/DashboardPage.test.tsx`：统计聚合与跳转。
- `src/web/workbench/WashStudio.tsx`：新版批量洗图真实提交页。
- `src/web/workbench/WashStudio.test.tsx`：预检、固定五输出、幂等、断点上传。
- `src/web/workbench/GenerateStudio.tsx`：聊天式提示词/参考图生图。
- `src/web/workbench/GenerateStudio.test.tsx`：上下文、比例跟随、顺序和继续修改。
- `src/web/workbench/TaskCenter.tsx`：真实任务列表、轮询和控制。
- `src/web/workbench/TaskCenter.test.tsx`：筛选、恢复、暂停、继续、停止和失败重试。
- `src/web/workbench/ResultLibrary.tsx`：真实分组结果、懒加载和下载。
- `src/web/workbench/ResultLibrary.test.tsx`：固定顺序、四并发、过期和下载。
- `src/web/workbench/SettingsPage.tsx`：真实桥接/模型状态和本地草稿设置。
- `src/web/workbench/SettingsPage.test.tsx`：真实状态和只清本机草稿。
- `src/web/workbench/workbench.css`：从已确认新版视觉整理出的生产样式。
- `src/web/workbench/types.ts`：新版页面共享的会话、任务、场景、步骤和状态类型。
- `src/web/workbench/draft-store.ts`：IndexedDB 草稿、24小时清理和哈希去重。
- `src/web/workbench/draft-store.test.ts`：恢复、过期和清除。

### 修改

- `src/worker/router.ts`：会话端点、Cookie兼容认证、批量元数据、结构参考图、幂等提交、手动失败重试和任务列表。
- `src/worker/router.test.ts`：统一会话、兼容认证、幂等和批量元数据接口测试。
- `src/worker/image-routes.test.ts`：Cookie会话下的自由生图和重试。
- `src/worker/state.ts`：固定五步骤和旧任务兼容。
- `src/shared/contracts.ts`：新增 API 输入输出类型。
- `src/web/lib/api.ts`：保留旧兼容客户端，仅补共享类型，不再作为新版页面凭证存储。
- `src/web/main.tsx`：只渲染 `WorkbenchApp`；`/live` 进入后由应用重定向根路径。
- `src/web/styles.css`：保留必要全局重置，移除旧界面冲突样式。
- `bridge/client.py`：领取结构参考图和补充要求。
- `bridge/runner.py`：把结构参考图和补充要求传给图片编辑调用，保持双并发启动方式。
- `bridge/prompts.py`：固定沙发保护规则和补充要求合并。
- `wrangler.jsonc`：保持 `/api/*` Worker-first，加入迁移所需兼容配置时才修改。

## Task 1：建立可回滚开发基线

**Files:**
- Create: `.gitignore`
- Verify: `package.json`, `wrangler.jsonc`, `migrations/`

- [ ] **Step 1: 写入最小 `.gitignore`**

```gitignore
node_modules/
dist/
.wrangler/
.dev.vars
*.log
*.bak
coverage/
```

- [ ] **Step 2: 初始化本地仓库并建立功能分支**

Run:

```powershell
git init
git add .gitignore package.json package-lock.json wrangler.jsonc tsconfig*.json vite.config.ts src bridge migrations docs
git commit -m "chore: capture pre-integration baseline"
git switch -c feat/full-workbench-integration
```

Expected: 工作树只剩明确忽略的运行产物；当前分支为 `feat/full-workbench-integration`。

- [ ] **Step 3: 记录当前线上版本**

Run:

```powershell
npx wrangler deployments list
```

Expected: 输出当前生产部署，保存版本ID到实施记录，不修改线上。

## Task 2：统一密码安全会话

**Files:**
- Create: `migrations/0008_unified_web_session_and_batch_metadata.sql`
- Create: `src/worker/auth-session.ts`
- Create: `src/worker/auth-session.test.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`

- [ ] **Step 1: 写失败测试，证明密码不会返回前端且Cookie可恢复**

```ts
it("logs in with the owner password and restores an HttpOnly session", async () => {
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "correct-password" }),
  }, env);
  expect(login.status).toBe(200);
  expect(login.headers.get("set-cookie")).toMatch(/changyi_session=.*HttpOnly.*Secure.*SameSite=Lax/i);
  expect(await login.text()).not.toContain("correct-password");

  const me = await app.request("/api/auth/me", {
    headers: { cookie: login.headers.get("set-cookie")!.split(";")[0] },
  }, env);
  expect(me.status).toBe(200);
  expect(await me.json()).toMatchObject({ kind: "admin", permissions: ["batch", "free", "results"] });
});
```

- [ ] **Step 2: 运行测试并确认因端点缺失而失败**

Run:

```powershell
npx vitest run src/worker/auth-session.test.ts src/worker/router.test.ts
```

Expected: FAIL，`/api/auth/login` 返回404。

- [ ] **Step 3: 增加会话迁移**

```sql
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_sessions_active_idx
ON auth_sessions(token_hash, expires_at, revoked_at);

ALTER TABLE jobs ADD COLUMN submit_key TEXT;
ALTER TABLE jobs ADD COLUMN display_name TEXT;
ALTER TABLE jobs ADD COLUMN custom_instructions TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS jobs_owner_submit_key_idx
ON jobs(owner_id, submit_key) WHERE submit_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS job_support_references (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  asset_key TEXT,
  original_name TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES jobs(id) ON DELETE CASCADE,
  UNIQUE(job_id, position)
);
```

- [ ] **Step 4: 实现会话令牌和Cookie**

```ts
export const SESSION_COOKIE = "changyi_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 180;

export function sessionCookie(token: string, maxAge = SESSION_TTL_SECONDS) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
```

`createSession()` 只把随机令牌的 SHA-256 写入D1；`readSession()` 每次检查 `revoked_at IS NULL` 和 `expires_at > now`。

- [ ] **Step 5: 在路由中增加登录、恢复和退出**

```ts
app.post("/api/auth/login", async (c) => {
  const { password } = await c.req.json<{ password?: string }>();
  if (!password || !timingSafeEqual(password, c.env.OWNER_KEY)) return unauthorized();
  const session = await createSession(c.env.DB, "owner");
  c.header("Set-Cookie", sessionCookie(session.token));
  return c.json({ kind: "admin", permissions: ["batch", "free", "results"] });
});

app.get("/api/auth/me", async (c) => {
  const session = await readSession(c.env.DB, c.req.header("cookie"));
  return session ? c.json({ kind: "admin", permissions: ["batch", "free", "results"] }) : unauthorized();
});

app.post("/api/auth/logout", async (c) => {
  await revokeSession(c.env.DB, c.req.header("cookie"));
  c.header("Set-Cookie", clearSessionCookie());
  return c.json({ ok: true });
});
```

- [ ] **Step 6: 让现有认证先读Cookie、再回退旧请求头**

```ts
const session = await readSession(c.env.DB, c.req.header("cookie"));
if (session) {
  c.set("owner", session.ownerId);
  c.set("actorKind", "admin");
  c.set("accessCodeId", null);
  c.set("isAdmin", true);
  return null;
}
// 保留原 Authorization / X-Staff-Code / X-Access-Code 分支
```

- [ ] **Step 7: 运行认证测试**

Run:

```powershell
npx vitest run src/worker/auth-session.test.ts src/worker/router.test.ts src/worker/image-routes.test.ts
```

Expected: PASS；旧请求头认证测试仍通过。

- [ ] **Step 8: 提交**

```powershell
git add migrations/0008_unified_web_session_and_batch_metadata.sql src/worker/auth-session.ts src/worker/auth-session.test.ts src/worker/router.ts src/worker/router.test.ts src/worker/image-routes.test.ts
git commit -m "feat: add persistent unified web sessions"
```

## Task 3：扩展批量任务元数据、结构参考图和幂等提交

**Files:**
- Modify: `src/shared/contracts.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`
- Modify: `bridge/client.py`
- Modify: `bridge/runner.py`
- Modify: `bridge/prompts.py`

- [ ] **Step 1: 写失败测试**

```ts
it("creates one idempotent five-step group per scene with support references", async () => {
  const body = {
    scenes: ["001.png", "客厅A.jpg"],
    keepReplacement: true,
    submitKey: "device-draft-1",
    displayName: "沙发批次",
    customInstructions: "去除抱枕",
    supportReferences: ["侧面.png", "细节.webp"],
  };
  const first = await authedPost("/api/jobs", body);
  const second = await authedPost("/api/jobs", body);
  expect(second.id).toBe(first.id);
  expect(await stepKinds(first.id)).toEqual([
    "replace", "front", "left45", "right45", "wide",
    "replace", "front", "left45", "right45", "wide",
  ]);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```powershell
npx vitest run src/worker/router.test.ts -t "idempotent five-step"
```

Expected: FAIL，响应没有幂等复用和结构参考图。

- [ ] **Step 3: 扩展契约**

```ts
export type CreateBatchJobInput = {
  scenes: string[];
  keepReplacement: true;
  submitKey: string;
  displayName: string;
  customInstructions?: string;
  supportReferences: string[];
  conflictStrategy: "resume";
};
```

验证：场景1–500、参考图0–4、名称非空、补充要求≤1200、`submitKey`≤128。

- [ ] **Step 4: 实现幂等创建和分块写入**

先按 `(owner_id, submit_key)` 查询并返回已有任务。新任务使用固定五步骤；场景和步骤以每批最多40个场景写入D1，避免单个超大 `DB.batch()`。

```ts
const existing = await c.env.DB.prepare(
  "SELECT id,status FROM jobs WHERE owner_id=? AND submit_key=?"
).bind(owner, input.submitKey).first();
if (existing) return c.json(existing);
```

- [ ] **Step 5: 扩展结构参考图上传**

新增：

```text
PUT /api/jobs/:id/assets/support/:referenceId
```

文件写入 `jobs/{jobId}/inputs/support/{referenceId}`，仅允许属于该草稿任务且未上传的引用记录。

- [ ] **Step 6: 扩展桥接领取响应**

沙发步骤增加：

```ts
{
  customInstructions: job.custom_instructions ?? "",
  supportReferenceAssetKeys: references.map((item) => item.asset_key)
}
```

旧字段保持不变。

- [ ] **Step 7: 桥接合并固定规则与补充要求**

```py
prompt = build_sofa_prompt(
    kind=step["kind"],
    custom_instructions=step.get("customInstructions", ""),
)
references = [
    client.get_asset(key)
    for key in step.get("supportReferenceAssetKeys", [])
]
```

输入顺序固定为主产品、结构参考图、当前场景图；角度步骤继续使用已成功替换基础图。

- [ ] **Step 8: 增加沙发失败步骤手动重试**

新增：

```text
POST /api/jobs/:jobId/steps/:stepId/retry
```

仅允许 `failed` 或 `skipped`，成功步骤返回409；若重试 `replace`，同时把因依赖失败而跳过的四角度恢复为 `pending`。

- [ ] **Step 9: 运行后端与桥接测试**

Run:

```powershell
npx vitest run src/worker/router.test.ts src/worker/state.test.ts
python -m unittest discover -s bridge -p "test_*.py"
```

Expected: PASS；固定五步骤、结构参考图、幂等和旧桥接兼容均通过。

- [ ] **Step 10: 提交**

```powershell
git add src/shared/contracts.ts src/worker/router.ts src/worker/router.test.ts bridge/client.py bridge/runner.py bridge/prompts.py
git commit -m "feat: extend batch jobs for full workbench inputs"
```

## Task 4：新版共享 API、认证和应用壳

**Files:**
- Create: `src/web/lib/workbench-api.ts`
- Create: `src/web/lib/workbench-api.test.ts`
- Create: `src/web/workbench/types.ts`
- Create: `src/web/workbench/AuthProvider.tsx`
- Create: `src/web/workbench/AuthProvider.test.tsx`
- Create: `src/web/workbench/WorkbenchApp.tsx`
- Create: `src/web/workbench/WorkbenchApp.test.tsx`
- Modify: `src/web/main.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
it("restores the cookie session and renders the new workbench only", async () => {
  server.use(http.get("/api/auth/me", () => HttpResponse.json({ kind: "admin", permissions: ["batch", "free", "results"] })));
  render(<WorkbenchApp />);
  expect(await screen.findByText("畅易图像工作台")).toBeInTheDocument();
  expect(screen.queryByText("内部员工")).not.toBeInTheDocument();
});
```

- [ ] **Step 2: 运行测试确认组件缺失**

Run:

```powershell
npx vitest run src/web/workbench/AuthProvider.test.tsx src/web/workbench/WorkbenchApp.test.tsx
```

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现Cookie API客户端**

```ts
export class WorkbenchApi {
  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`/api${path}`, {
      ...init,
      credentials: "same-origin",
      headers: { ...init?.headers },
    });
    if (!response.ok) throw await WorkbenchApiError.from(response);
    return response.json() as Promise<T>;
  }
  login(password: string) {
    return this.request<Session>("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
  }
}
```

- [ ] **Step 4: 实现认证上下文**

初始化调用 `/auth/me`；401显示统一密码登录；成功只在React内保存会话对象。退出调用 `/auth/logout`，不读写密码到 `localStorage`。

- [ ] **Step 5: 实现唯一根应用**

导航固定为首页、创作中心、任务中心、结果库、设置。`window.location.pathname === "/live"` 时使用 `history.replaceState({}, "", "/")`。

- [ ] **Step 6: 修改入口**

```tsx
import { WorkbenchApp } from "./workbench/WorkbenchApp";
import "./workbench/workbench.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><WorkbenchApp /></React.StrictMode>,
);
```

- [ ] **Step 7: 运行测试**

Run:

```powershell
npx vitest run src/web/lib/workbench-api.test.ts src/web/workbench/AuthProvider.test.tsx src/web/workbench/WorkbenchApp.test.tsx
```

Expected: PASS；源码扫描不含 `changyi-live-credential` 或预览登录标记。

- [ ] **Step 8: 提交**

```powershell
git add src/web/lib/workbench-api* src/web/workbench src/web/main.tsx
git commit -m "feat: make the new workbench the only web entry"
```

## Task 5：真实首页和任务中心

**Files:**
- Create: `src/web/workbench/DashboardPage.tsx`
- Create: `src/web/workbench/DashboardPage.test.tsx`
- Create: `src/web/workbench/TaskCenter.tsx`
- Create: `src/web/workbench/TaskCenter.test.tsx`
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/router.test.ts`

- [ ] **Step 1: 写首页和任务控制失败测试**

```tsx
it("shows real task totals and resumes only the selected paused job", async () => {
  api.listTasks.mockResolvedValue([
    { id: "a", status: "running", total: 355, succeeded: 49, failed: 6 },
    { id: "b", status: "paused", total: 20, succeeded: 10, failed: 0 },
  ]);
  render(<TaskCenter api={api} />);
  expect(await screen.findByText("355")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /继续 b/ }));
  expect(api.controlJob).toHaveBeenCalledWith("b", "resume");
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```powershell
npx vitest run src/web/workbench/DashboardPage.test.tsx src/web/workbench/TaskCenter.test.tsx
```

Expected: FAIL，组件不存在。

- [ ] **Step 3: 增加当前统一用户任务列表端点**

```text
GET /api/tasks?status=all&type=all&limit=200
```

返回字段：

```ts
type TaskSummary = {
  id: string;
  displayName: string;
  taskType: "sofa_pipeline" | "image_generation" | "image_reference_edit";
  status: string;
  total: number;
  succeeded: number;
  failed: number;
  queuePosition: number | null;
  createdAt: string;
  expiresAt: string | null;
};
```

查询仍按当前 `owner_id` 隔离；管理员旧全局端点不删除。

- [ ] **Step 4: 实现首页真实聚合**

由任务列表计算运行中、排队中、今日完成和失败数；桥接状态和模型使用真实接口，失败时显示“连接中断”而不是伪在线。

- [ ] **Step 5: 实现任务中心**

10秒轮询列表；当前详情只允许一个在途请求；页面隐藏时暂停高频轮询，恢复可见时立即刷新。按钮调用真实 pause/resume/stop/retry。

- [ ] **Step 6: 运行测试**

Run:

```powershell
npx vitest run src/worker/router.test.ts src/web/workbench/DashboardPage.test.tsx src/web/workbench/TaskCenter.test.tsx
```

Expected: PASS。

- [ ] **Step 7: 提交**

```powershell
git add src/worker/router.ts src/worker/router.test.ts src/web/lib/workbench-api.ts src/web/workbench/DashboardPage* src/web/workbench/TaskCenter*
git commit -m "feat: connect dashboard and task center to live data"
```

## Task 6：批量洗图完整接入

**Files:**
- Create: `src/web/workbench/WashStudio.tsx`
- Create: `src/web/workbench/WashStudio.test.tsx`
- Create: `src/web/workbench/draft-store.ts`
- Create: `src/web/workbench/draft-store.test.ts`
- Modify: `src/web/lib/workbench-api.ts`

- [ ] **Step 1: 写预检和提交失败测试**

```tsx
it("does not call the API before confirmation and submits one five-output group per selected scene", async () => {
  render(<WashStudio api={api} />);
  await selectProduct("sofa.png");
  await selectScenes(["2.jpg", "10.jpg"]);
  await user.click(screen.getByRole("button", { name: "扫描并预览" }));
  expect(api.createBatchJob).not.toHaveBeenCalled();
  expect(screen.getByText("2.jpg")).toBeInTheDocument();
  expect(screen.getByText("10.jpg")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "确认执行" }));
  expect(api.createBatchJob).toHaveBeenCalledWith(expect.objectContaining({
    scenes: ["2.jpg", "10.jpg"],
    keepReplacement: true,
  }));
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```powershell
npx vitest run src/web/workbench/WashStudio.test.tsx src/web/workbench/draft-store.test.ts
```

Expected: FAIL。

- [ ] **Step 3: 实现草稿存储**

IndexedDB记录主产品Blob、参考图、场景图、顺序、补充要求、更新时间和 `submitKey`。超过24小时自动删除；清理只作用于本机数据库。

- [ ] **Step 4: 实现本地扫描**

支持 PNG/JPG/JPEG/WEBP、单图25MiB、场景1–500、参考图0–4、SHA-256去重、自然排序。扫描只更新预览清单。

- [ ] **Step 5: 实现确认上传**

创建任务后：

1. 上传主产品。
2. 最多双并发上传结构参考图。
3. 最多双并发上传场景图。
4. 调用确认端点。
5. 保存活动任务ID并跳转任务中心。

每个资源成功后写入草稿上传状态；刷新后只补缺失资源。

- [ ] **Step 6: 固定五输出**

界面只显示替换基础图、正面、左45°、右45°、远景，正式结果数恒为 `场景数 × 5`，不显示近景和输出勾选。

- [ ] **Step 7: 运行测试**

Run:

```powershell
npx vitest run src/web/workbench/WashStudio.test.tsx src/web/workbench/draft-store.test.ts src/worker/router.test.ts
```

Expected: PASS。

- [ ] **Step 8: 提交**

```powershell
git add src/web/workbench/WashStudio* src/web/workbench/draft-store* src/web/lib/workbench-api.ts
git commit -m "feat: connect batch sofa generation workflow"
```

## Task 7：聊天式提示词与参考图生图

**Files:**
- Create: `src/web/workbench/GenerateStudio.tsx`
- Create: `src/web/workbench/GenerateStudio.test.tsx`
- Modify: `src/web/lib/workbench-api.ts`
- Modify: `src/worker/image-routes.test.ts`

- [ ] **Step 1: 写失败测试**

```tsx
it("uses the first reference ratio by default and continues from a selected result", async () => {
  render(<GenerateStudio api={api} />);
  await uploadReferences([{ name: "room.png", width: 1600, height: 900 }]);
  await user.type(screen.getByRole("textbox"), "替换成深色沙发");
  await user.click(screen.getByRole("button", { name: "生成 4 张图片" }));
  expect(api.createImageJob).toHaveBeenCalledWith(expect.objectContaining({
    ratio: "source",
    count: 4,
  }));
  await user.click(await screen.findByRole("button", { name: "继续修改 V1" }));
  expect(screen.getByText("已将 V1 作为下一轮参考图")).toBeInTheDocument();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```powershell
npx vitest run src/web/workbench/GenerateStudio.test.tsx
```

Expected: FAIL。

- [ ] **Step 3: 实现模型和输入**

加载真实模型；提示词≤8000；参考图0–10；输出1–8；默认比例为有参考图时 `source`、无参考图时 `auto`。

- [ ] **Step 4: 实现聊天上下文**

```ts
type ContextMessage = { role: "user" | "assistant"; text: string };
```

只提交最近8条已确认消息。选择结果继续修改时，把结果Blob作为下一轮第一参考图并增加一条assistant上下文摘要。

- [ ] **Step 5: 实现固定结果槽位**

按 `position` 渲染 V1–Vn。每个槽位独立显示 pending/claimed/succeeded/failed；失败按钮调用 `/image-jobs/:jobId/steps/:stepId/retry`。

- [ ] **Step 6: 运行测试**

Run:

```powershell
npx vitest run src/web/workbench/GenerateStudio.test.tsx src/worker/image-routes.test.ts
```

Expected: PASS。

- [ ] **Step 7: 提交**

```powershell
git add src/web/workbench/GenerateStudio* src/web/lib/workbench-api.ts src/worker/image-routes.test.ts
git commit -m "feat: connect conversational image generation"
```

## Task 8：稳定预览、真实结果库和下载

**Files:**
- Create: `src/web/lib/preview-queue.ts`
- Create: `src/web/lib/preview-queue.test.ts`
- Create: `src/web/lib/stream-download.ts`
- Create: `src/web/lib/stream-download.test.ts`
- Create: `src/web/workbench/ResultLibrary.tsx`
- Create: `src/web/workbench/ResultLibrary.test.tsx`

- [ ] **Step 1: 写四并发和去重失败测试**

```ts
it("never exceeds four active previews and does not duplicate an observed step", async () => {
  const queue = createPreviewQueue(4);
  let active = 0;
  let peak = 0;
  const run = () => new Promise<void>((resolve) => {
    active += 1;
    peak = Math.max(peak, active);
    releases.push(() => { active -= 1; resolve(); });
  });
  for (let index = 0; index < 10; index += 1) queue.enqueue({ key: `s${index}`, run });
  queue.enqueue({ key: "s0", run });
  expect(peak).toBe(4);
  expect(queue.size()).toBe(10);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```powershell
npx vitest run src/web/lib/preview-queue.test.ts src/web/workbench/ResultLibrary.test.tsx
```

Expected: FAIL。

- [ ] **Step 3: 实现稳定预览队列**

一个页面生命周期只创建一个 `IntersectionObserver`；请求ID同时存在于 queued/active/ready 任一集合时拒绝重复；只有用户点击重试才清除 error/expired 的请求标记。

- [ ] **Step 4: 实现真实结果分组**

沙发任务按场景 `position`，步骤按 `replace/front/left45/right45/wide` 排序。旧任务缺少显示名时使用原 `source_name`。自由生图按输出 `position` 排序。

- [ ] **Step 5: 实现下载**

单图直接保存；单组ZIP按以下文件名：

```text
原文件名_00_替换基础图.png
原文件名_01_正面.png
原文件名_02_左前45度.png
原文件名_03_右前45度.png
原文件名_04_远景.png
```

批次ZIP使用File System Access API增量写入；不支持时禁用超大整批ZIP并提供逐组ZIP，不创建巨型内存Blob。

- [ ] **Step 6: 运行测试**

Run:

```powershell
npx vitest run src/web/lib/preview-queue.test.ts src/web/lib/stream-download.test.ts src/web/workbench/ResultLibrary.test.tsx
```

Expected: PASS。

- [ ] **Step 7: 提交**

```powershell
git add src/web/lib/preview-queue* src/web/lib/stream-download* src/web/workbench/ResultLibrary*
git commit -m "feat: add stable live results and downloads"
```

## Task 9：设置、视觉整合和演示内容清除

**Files:**
- Create: `src/web/workbench/SettingsPage.tsx`
- Create: `src/web/workbench/SettingsPage.test.tsx`
- Create: `src/web/workbench/workbench.css`
- Modify: `src/web/workbench/WorkbenchApp.tsx`
- Modify: `src/web/styles.css`

- [ ] **Step 1: 写失败测试**

```tsx
it("shows real bridge state and clears only local drafts", async () => {
  api.bridgeStatus.mockResolvedValue({ online: true, models: ["gpt-image-1"] });
  render(<SettingsPage api={api} draftStore={draftStore} />);
  expect(await screen.findByText("已连接")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "清除当前设备草稿" }));
  expect(draftStore.clear).toHaveBeenCalled();
  expect(api.deleteJobs).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: 运行测试确认失败**

Run:

```powershell
npx vitest run src/web/workbench/SettingsPage.test.tsx src/web/workbench/WorkbenchApp.test.tsx
```

Expected: FAIL。

- [ ] **Step 3: 迁移已确认视觉**

使用深海军蓝、青绿和紫色令牌；238px侧栏、76px sticky顶栏、浅灰工作区、白卡片和克制阴影。保留焦点环、`aria-current`、`aria-pressed`、`aria-expanded`、`prefers-reduced-motion`。

- [ ] **Step 4: 删除全部演示内容**

源码扫描必须为0：

```powershell
rg -n "模拟开始|预览版本|真实接入后启用|当前是交互预览版|近景图|changyi-preview-session" src/web
```

Expected: 无输出。

- [ ] **Step 5: 运行测试和生产构建**

Run:

```powershell
npx vitest run
npx vite build
```

Expected: 全部测试通过；构建成功。若旧测试类型定义导致 `tsc -b` 失败，必须修复测试类型，不允许跳过作为最终交付。

- [ ] **Step 6: 提交**

```powershell
git add src/web
git commit -m "feat: finish the production workbench interface"
```

## Task 10：迁移、密钥、发布与线上验证

**Files:**
- Verify: `migrations/0008_unified_web_session_and_batch_metadata.sql`
- Verify: `wrangler.jsonc`
- Verify: production Worker and bridge

- [ ] **Step 1: 运行完整本地验证**

Run:

```powershell
npx vitest run
npm run typecheck
npx vite build
python -m unittest discover -s bridge -p "test_*.py"
```

Expected: 命令全部退出0。

- [ ] **Step 2: 预览远程迁移SQL**

Run:

```powershell
npx wrangler d1 migrations list changyicn-sofa-pipeline --remote
```

Expected: 仅 `0008_unified_web_session_and_batch_metadata.sql` 待应用。

- [ ] **Step 3: 应用增量迁移**

Run:

```powershell
npx wrangler d1 migrations apply changyicn-sofa-pipeline --remote
```

Expected: 0008成功；旧表和旧行数未减少。

- [ ] **Step 4: 更新统一密码密钥**

Run:

```powershell
npx wrangler secret put OWNER_KEY
```

在交互输入中输入用户已提供的统一密码；不得写入命令、文件或日志。

- [ ] **Step 5: 发布**

Run:

```powershell
npx wrangler deploy
```

Expected: 自定义域名仍为 `app.changyicn.com`，新版本部署成功。

- [ ] **Step 6: 线上烟雾验证**

验证：

```text
GET  /                         -> 200，新版工作台
GET  /live                     -> 200后客户端回根路径
POST /api/auth/login           -> 错误密码401，正确密码200并Set-Cookie
GET  /api/auth/me              -> Cookie会话200
GET  /api/tasks                -> 包含现有355步骤任务
GET  /api/bridge/status        -> 返回真实心跳
GET  /api/results?type=all     -> 历史结果可见
```

再建立一个不确认的草稿任务验证上传契约，随后停止/清理该测试草稿，不调用图片生成。

- [ ] **Step 7: 最终代码审查**

使用 `superpowers:requesting-code-review`，核对：

- 无明文密码。
- 无破坏性D1迁移。
- 旧认证头和桥接接口兼容。
- 355任务可见。
- 固定五输出。
- 无演示按钮。
- 预览四并发且不闪烁。
- 刷新不重复提交。

- [ ] **Step 8: 合并功能分支并记录发布**

```powershell
git switch master
git merge --ff-only feat/full-workbench-integration
git tag workbench-production-2026-07-25
```

Expected: 快进合并；标签指向已验证并发布的源码状态。
