# 上下文聊天生图与结果稳定显示 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 Image 工作室改造成支持拖拽附件和多轮参考的聊天窗口，移除普通比例选择并修复批量结果图片闪烁。

**Architecture:** 前端新增独立的会话状态与输入框组件，每一轮消息仍映射为一个现有 Worker 图片任务。共享任务组装器负责历史文本和参考图顺序；桥接根据是否包含参考图选择 `size=auto` 或模型标准输出。沙发结果轮询使用稳定快照阻止无变化状态提交。

**Tech Stack:** React 19、TypeScript、Vitest、Cloudflare Worker/D1/KV、Python 3 unittest、本地 CLIProxy OpenAI 兼容接口。

---

## 文件结构

- Create `src/web/lib/chat-session.ts`：纯函数会话模型、上下文裁剪、参考图排序。
- Create `src/web/lib/chat-session.test.ts`：会话和上下文单元测试。
- Create `src/web/components/ChatComposer.tsx`：一体式提示词、拖拽附件、排序和发送。
- Create `src/web/components/ChatComposer.test.tsx`：输入、拖拽、键盘和附件交互测试。
- Modify `src/web/components/ImageStudio.tsx`：聊天记录、任务生命周期、结果 Blob 与新建对话。
- Modify `src/web/components/ImageStudio.test.tsx`：多轮上下文、失败重试、切换会话竞态测试。
- Modify `src/web/lib/image-task.ts`：移除普通比例 UI 依赖，解析明确的方向要求。
- Modify `src/web/lib/image-task.test.ts`：原图比例与明确覆盖规则。
- Modify `src/shared/contracts.ts`：图片任务比例变为 `auto | square | landscape | portrait`，`auto` 为默认。
- Modify `src/worker/router.ts`：接受并保存 `auto`，保持旧任务兼容。
- Modify `src/worker/image-routes.test.ts`：Worker 契约测试。
- Modify `bridge/client.py`：参考图编辑固定 `size=auto`；纯提示词默认标准输出。
- Modify `bridge/runner.py`：新比例字段路由兼容。
- Modify `bridge/tests/test_task6.py`：请求参数和参考顺序测试。
- Modify `src/web/components/SofaStudio.tsx`：稳定结果快照，阻止无变化刷新。
- Modify `src/web/components/SofaStudio.test.tsx`：相同轮询不重复提交结果区测试。
- Modify `src/web/styles.css`：聊天窗口、拖拽态、消息、移动端和减少动态效果样式。

### Task 1: 稳定批量结果，修复图片闪烁

**Files:**
- Modify: `src/web/components/SofaStudio.tsx`
- Test: `src/web/components/SofaStudio.test.tsx`

- [ ] **Step 1: 写失败测试**

使用连续相同的 `status()` 响应驱动两次轮询，并通过 `Profiler` 或受控画廊渲染计数断言第二次相同响应不产生新的结果提交；另一个测试改变步骤状态，断言必须更新。

```tsx
expect(resultCommits).toBe(1);
await advancePolling();
expect(resultCommits).toBe(1);
status.steps[0].status = "succeeded";
await advancePolling();
expect(resultCommits).toBe(2);
```

- [ ] **Step 2: 验证 RED**

Run: `npm.cmd test -- src/web/components/SofaStudio.test.tsx`
Expected: FAIL，第二次相同轮询仍增加一次结果提交。

- [ ] **Step 3: 最小实现稳定快照**

在轮询 effect 内保存最近显示快照，仅比较场景名和每个步骤的 `id/kind/status/error/previewUrl/downloadUrl`。只有签名变化才调用 `setOwnedGroups`。

```ts
let visibleSignature = "";
const nextSignature = JSON.stringify(item.groups);
if (nextSignature !== visibleSignature) {
  visibleSignature = nextSignature;
  setOwnedGroups(item.groups);
}
```

保持现有 generation/disposed guard 和 Blob URL 回收逻辑不变。

- [ ] **Step 4: 验证 GREEN 与回归**

Run: `npm.cmd test -- src/web/components/SofaStudio.test.tsx`
Expected: PASS，包含相同响应不刷新、变化响应正常刷新、竞态 URL 回收。

### Task 2: 会话模型与上下文组装

**Files:**
- Create: `src/web/lib/chat-session.ts`
- Create: `src/web/lib/chat-session.test.ts`

- [ ] **Step 1: 写失败测试**

定义 `ChatTurn`、`ChatAttachment`、`ChatResult` 和 `buildContextRequest` 的期望。覆盖第一轮、后续轮、最近成功结果、8 轮文本裁剪、附件去重和新会话清空。

```ts
expect(buildContextRequest(turns, draft).references.map((item) => item.role))
  .toEqual(["previous-result", "historical-reference", "current-reference"]);
expect(buildContextRequest(turns, draft).messages).toHaveLength(8);
```

- [ ] **Step 2: 验证 RED**

Run: `npm.cmd test -- src/web/lib/chat-session.test.ts`
Expected: FAIL，因为模块尚不存在。

- [ ] **Step 3: 实现纯函数模型**

导出：

```ts
export type ChatTurn = { id: string; prompt: string; references: ChatAttachment[]; state: "queued"|"running"|"finished"|"error"; result?: ChatResult; error?: string };
export function buildContextRequest(turns: ChatTurn[], draft: ChatDraft): ContextRequest;
export function retryDraft(turn: ChatTurn): ChatDraft;
```

`buildContextRequest` 选取最近成功结果，保留最近 8 条文本，按设计顺序去重图片。

- [ ] **Step 4: 验证 GREEN**

Run: `npm.cmd test -- src/web/lib/chat-session.test.ts`
Expected: PASS。

### Task 3: 一体式聊天拖拽输入框

**Files:**
- Create: `src/web/components/ChatComposer.tsx`
- Create: `src/web/components/ChatComposer.test.tsx`
- Modify: `src/web/styles.css`

- [ ] **Step 1: 写失败交互测试**

覆盖点击选图、拖拽多图、拖拽高亮、文件格式拒绝、附件删除、上下移动、Enter 发送、Shift+Enter 换行和发送前不调用 API。

```tsx
fireEvent.drop(dropZone, { dataTransfer: { files: [png, jpg] } });
expect(screen.getAllByRole("img", { name: /附件/ })).toHaveLength(2);
expect(onSend).not.toHaveBeenCalled();
```

- [ ] **Step 2: 验证 RED**

Run: `npm.cmd test -- src/web/components/ChatComposer.test.tsx`
Expected: FAIL，因为组件尚不存在。

- [ ] **Step 3: 实现组件**

组件仅管理草稿输入和附件 URL，暴露 `onSend(draft)`；发送成功后才清空草稿。所有对象 URL 在删除、清空和卸载时撤销。

```tsx
<section className="chat-composer" data-dragging={dragging}>
  <AttachmentStrip attachments={attachments} />
  <textarea aria-label="描述要生成或修改的画面" />
  <button type="button" onClick={send}>生成</button>
</section>
```

- [ ] **Step 4: 实现 A+C 视觉**

保持现有森林绿、黄铜色和纸张色；聊天框使用大圆角但不改为通用聊天软件蓝色。拖拽态只强化边框和底色，不加入闪烁动画；移动端附件横向滚动。

- [ ] **Step 5: 验证 GREEN 和无障碍**

Run: `npm.cmd test -- src/web/components/ChatComposer.test.tsx`
Expected: PASS，键盘与拖拽路径均通过。

### Task 4: ImageStudio 多轮聊天任务接线

**Files:**
- Modify: `src/web/components/ImageStudio.tsx`
- Modify: `src/web/components/ImageStudio.test.tsx`
- Modify: `src/web/lib/api.ts`

- [ ] **Step 1: 写端到端组件失败测试**

覆盖第一轮发送、完成后显示助手图片、第二轮自动附带上一结果、失败原地重试、新建对话清空上下文、在途请求切换会话后不回写。

```tsx
await sendTurn("换成深色", [reference]);
await finishTurn(firstResult);
await sendTurn("灯光再暖一点", []);
expect(secondJob.referenceRoles[0]).toBe("previous-result");
```

- [ ] **Step 2: 验证 RED**

Run: `npm.cmd test -- src/web/components/ImageStudio.test.tsx`
Expected: FAIL，现有组件只有单结果画布。

- [ ] **Step 3: 拆除旧比例控件并接入 ChatComposer**

用消息列表替换单结果画布；每轮维护独立 jobId、状态、Blob URL 和错误。生成按钮调用 Task 2 的上下文组装器。`newConversationGeneration` guard 阻止旧请求回写。

- [ ] **Step 4: 实现结果、重试与清理**

每个完成消息提供下载；失败消息生成新的草稿但不自动提交。新建对话撤销当前会话 Blob URL，清空 turns/draft/job 关联，不调用删除 API。

- [ ] **Step 5: 验证 GREEN**

Run: `npm.cmd test -- src/web/components/ImageStudio.test.tsx`
Expected: PASS，多轮、重试、清空与竞态覆盖。

### Task 5: 自动比例契约与桥接请求

**Files:**
- Modify: `src/shared/contracts.ts`
- Modify: `src/web/lib/image-task.ts`
- Modify: `src/web/lib/image-task.test.ts`
- Modify: `src/worker/router.ts`
- Modify: `src/worker/image-routes.test.ts`
- Modify: `bridge/client.py`
- Modify: `bridge/runner.py`
- Modify: `bridge/tests/test_task6.py`

- [ ] **Step 1: 写前后端失败测试**

断言默认任务 ratio 为 `auto`，旧的 `square/landscape/portrait` 仍可读取；参考图编辑向 `/images/edits` 发送 `size=auto`；纯提示词生成省略强制尺寸或使用 API 标准值；明确方向提示可映射到支持尺寸。

```python
self.assertIn(b'name="size"\r\n\r\nauto', multipart_body)
```

- [ ] **Step 2: 验证 RED**

Run: `npm.cmd test -- src/web/lib/image-task.test.ts src/worker/image-routes.test.ts`
Run: `python -m unittest bridge.tests.test_task6 -v`
Expected: FAIL，当前仍依赖手工比例选择。

- [ ] **Step 3: 实现兼容契约**

将新任务默认值设为 `auto`。旧任务字段继续接受。提示词只解析明确表达，不从普通文字猜测画面方向。

- [ ] **Step 4: 实现桥接参数**

`edit_images` 使用 `size=auto`；`generate` 的 `auto` 使用 CLIProxy 模型标准输出。不得增加白边处理或本地裁切。

- [ ] **Step 5: 验证 GREEN**

Run: `npm.cmd test -- src/web/lib/image-task.test.ts src/worker/image-routes.test.ts`
Run: `python -m unittest bridge.tests.test_task6 -v`
Expected: PASS。

### Task 6: 集成复核与发布门禁

**Files:**
- Review all files listed above
- Update: `docs/superpowers/plans/2026-07-18-context-chat-image-and-stable-results.md` checkboxes

- [ ] **Step 1: 独立规格复核**

逐项对照设计文档，确认上下文顺序、8 轮限制、比例规则、拖拽不自动提交、失败重试和闪烁修复均有实现与测试。

- [ ] **Step 2: 独立质量复核**

检查 Blob URL 生命周期、异步 generation guard、重复文件、移动端键盘操作、错误提示、敏感信息和 UTF-8。

- [ ] **Step 3: 完整验证**

Run: `npm.cmd test`
Expected: 0 failed。

Run: `npm.cmd run typecheck`
Expected: exit 0。

Run: `npm.cmd run build`
Expected: exit 0。

Run: `python -m unittest discover -s bridge/tests -v`
Expected: 0 failed。

Run: `python -m py_compile bridge/client.py bridge/runner.py bridge/prompts.py`
Expected: exit 0。

- [ ] **Step 4: 线上前置检查**

只检查部署内容和迁移需求，不调用图片接口。发布后验证网站 HTTP 200、未授权 401、桥接连续两个心跳和模型列表。

## 计划自检

- 设计文档九个章节均映射到 Task 1–6。
- 所有实现项均已给出具体文件、步骤和验证命令。
- 新契约统一使用 `auto | square | landscape | portrait`；界面不显示比例选择。
- 图片上下文顺序在前端组装、Worker 清单和桥接上传测试中保持一致。
- 项目不是 Git 仓库，各任务以测试和两阶段复核代替提交检查点。
