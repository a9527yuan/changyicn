# Gemini 主通道生图路由设计

日期：2026-07-28

## 目标

将畅易图像网站的所有新生图任务默认路由到 `gemini-3.1-flash-image`。GPT 图片模型仅作为单步骤临时备用通道；备用结束后，下一步骤必须重新从 Gemini 开始。

本次调整覆盖批量洗图、参考图编辑、提示词生图和后续角度图生成。已经成功完成的结果不重新生成，用户上传的原图不修改。

## 已验证事实

- CLIProxyAPI 已成功接入 Gemini OAuth 账号，并能读取 `gemini-3.1-flash-image`。
- Gemini 图片模型不能调用 CLIProxyAPI 的 `/v1/images/generations` 或 `/v1/images/edits`。
- Gemini 图片模型通过原生 Gemini `generateContent` 接口可以接受文本与多张参考图，并返回内嵌图片数据。
- 同一组主产品和场景的实测中，Gemini 在 20.62 秒内成功返回图片；`gpt-image-2` 返回 HTTP 500。
- Gemini 测试结果保持了原场景约 3:4 的画面比例，并且没有上下白边。

## 路由规则

每个图片步骤独立执行以下流程：

1. 首次尝试始终调用 `gemini-3.1-flash-image`。
2. Gemini 成功时立即保存结果并结束当前步骤。
3. Gemini 遇到可重试错误时，当前步骤自动调用 `gpt-image-2` 一次。
4. GPT 成功时保存结果并结束当前步骤。
5. GPT 仍失败时按现有失败记录与重试规则结束当前步骤，不阻塞其他步骤。
6. 无论当前步骤是否使用过 GPT，下一步骤都重新从 Gemini 开始。

不会把一次 GPT 备用升级为全局通道切换，也不会让一个任务后续永久停留在 GPT。

## 可触发 GPT 备用的错误

以下 Gemini 错误触发单次 GPT 备用：

- 请求超时或连接中断；
- HTTP 408；
- HTTP 429；
- HTTP 500、502、503、504；
- 返回体缺少可解码图片；
- 返回的图片数据损坏或无法识别。

以下错误不触发 GPT 备用，直接按现有规则记录失败：

- HTTP 400 等明确的输入或参数错误；
- HTTP 401、403 等账号或权限错误；
- 输入图片损坏、超限或格式不支持；
- 本地文件读取或结果保存失败。

这样可以避免用 GPT 掩盖配置、权限或输入数据问题。

## 桥接实现

在本地桥接客户端中增加 Gemini 原生图片适配器：

- 将提示词和 1–10 张参考图转换为 Gemini `contents[].parts[]`；
- 图片使用 `inlineData` 传入；
- 请求本地 CLIProxyAPI 的 `/v1beta/models/gemini-3.1-flash-image:generateContent`；
- 请求 `generationConfig.responseModalities = ["TEXT", "IMAGE"]`；
- 从响应的 `candidates[].content.parts[].inlineData` 解码第一张图片；
- 复用现有图片大小限制、PNG 校验、步骤完成上报和结果保存逻辑。

现有 OpenAI `/images/generations` 与 `/images/edits` 调用保留为 GPT 备用实现。

调度器只负责每个步骤的 Gemini→GPT 尝试顺序，不改变现有串行或并发控制、暂停、停止、断点续跑和任务状态机。

## 网站行为

- 上传与生成页面不再要求用户选择 GPT；新建任务统一保存 `gemini-3.1-flash-image` 为首选模型。
- GPT 图片模型只保留在服务状态或设置列表中，作为内部备用通道，不作为普通任务选项。
- 用户无需手动切换备用通道。
- 旧任务已成功结果保持不变；失败步骤只有在用户现有的重试操作触发后才按新路由重新执行。即使旧任务原来保存的是 GPT 模型，重试步骤也先使用 Gemini。

## 错误与安全

- 日志不得记录 API Key、OAuth 令牌、参考图 Base64 或完整上游响应。
- 对外错误信息保持现有脱敏规则。
- Gemini 和 GPT 均失败时，记录两个通道的错误类别，但只向页面返回简短可理解的失败原因。
- 单次备用调用不增加调度并发，不绕过现有限流和休眠保护。

## 测试

先写失败测试，再实现：

1. Gemini 原生请求包含提示词、参考图和图片输出声明。
2. Gemini 内嵌图片响应能够正确解码。
3. Gemini 成功时不会调用 GPT。
4. Gemini 可重试失败时只调用 GPT 一次。
5. Gemini 400、401、403 时不会调用 GPT。
6. 当前步骤使用 GPT 后，下一步骤仍先调用 Gemini。
7. 网站新任务统一提交 Gemini，普通任务入口不再把 GPT 作为可选首选模型。
8. 现有暂停、停止、断点续跑与并发测试保持通过。

完成后运行全部 Python 测试、前端测试、类型检查和生产构建，并使用本地 CLIProxyAPI 做一张真实参考图回归测试。
