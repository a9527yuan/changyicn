# GPT 自适应三通道生图桥接运维手册

本手册只操作本地桥接进程与桥接状态。生产环境必须恰好运行一个 `bridge.runner`；三个通道由这一个进程内部的 worker 提供，禁止通过启动多个 runner 扩容。

不要把 `CHANGYI_BRIDGE_KEY`、`CLI_PROXY_API_KEY`、CLIProxy Codex 授权令牌或网站密码写入脚本、文档、日志和命令历史。

## 生产配置

两个启动入口均应使用：

- `CLI_PROXY_IMAGE_MODEL=gpt-image-2`
- `CHANGYI_BRIDGE_MAX_WORKERS=3`
- `CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY=true`
- `CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS=1800`（没有外部设置时）

`MAX_WORKERS=3` 和自适应 `true` 是未设置环境变量时的默认值。启动脚本会保留外部显式配置：`CHANGYI_BRIDGE_MAX_WORKERS` 只接受 `1`、`2`、`3`，`CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY` 只接受 `true`、`false`；其他值 fail closed，runner 不启动。

所有图片步骤直接调用 GPT Image 2。任务中遗留的旧模型字段不会改变生产路由。每个参考图在上传前只在内存中处理：最长边超过 2048 像素时等比缩小并校正 EXIF 方向；不会修改、移动或覆盖用户原图，也不会写入临时预处理文件。

三个 CLIProxy Codex 授权必须都处于有效状态。只检查授权是否有效及通道健康，不复制、打印或记录令牌内容；运维记录中仅写通道编号、检查时间和有效/无效结果。

## 启动与重启

在项目根目录检查 runner：

```powershell
$bridges = Get-CimInstance Win32_Process |
  Where-Object {
    $_.Name -eq "python.exe" -and
    $_.CommandLine -match "\-u\s+\-m\s+bridge\.runner"
  }
$bridges | Select-Object ProcessId, ParentProcessId, CommandLine
($bridges | Measure-Object).Count
```

首次启动前计数应为 `0`。确认生产配置及三个授权有效后，只运行一次：

```powershell
& .\scripts\start-image-bridge.ps1
```

也可从命令提示符运行：

```bat
bridge\run_bridge.bat
```

启动后计数必须为 `1`。重启时，只停止命令行为 `python -u -m bridge.runner` 的进程，确认计数为 `0` 后再启动一次。不要停止 CLIProxy 或其他 Python 程序，也不要在旧 runner 尚未退出时启动新 runner。

## 状态语义与账号健康

登录 `https://app.changyicn.com/`，在“结果”页查看桥接状态。`mode` 表示并发控制器当前允许的容量状态，不是逐账号健康探针：

- `triple`：控制器容量上限为三个 worker。
- `dual_protection`：保护性容量为两个 worker。
- `single_protection`：保护性容量为一个 worker。
- `auth_blocked`：授权不足，停止领取新任务。
- 回退到 `MAX_WORKERS=2` 后，正常容量状态为 `dual`；保护时仍可为 `single_protection`。

`activeWorkers` 是当前正在处理的在途步骤数，不是健康账号数。空闲或队列不足时，即使三个账号均健康，`activeWorkers` 也可能小于 `3`。只有候选窗口内队列持续饱和时观察到峰值 `activeWorkers=3`，才能证明三个 worker 曾实际并发；不能据此证明三个 CLIProxy Codex 账号分别健康。

逐账号健康必须单独检查：

1. 优先在 CLIProxy 管理面板或 Management API 中逐一确认三个账号授权可用且配额正常，只记录脱敏账号标识和有效/无效结果，禁止输出 token。
2. 如果当前管理面板或 Management API 不可用，先验证三个 auth JSON 均可解析且各自存在 refresh token；只记录文件或账号的脱敏标识和结构检查结果，不显示字段值。
3. 随后的 canary 必须通过请求日志确认三份凭据都被选择过；日志只记录脱敏账号标识，禁止记录 access token、refresh token 或完整 auth JSON。

无论处于哪种模式，本机都必须恰好只有一个 runner，最近心跳应持续更新。使用 D1 检查在途数量：

```powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT COUNT(*) AS claimed_count FROM steps WHERE status='claimed';"
```

`claimed_count` 不得超过当前容量上限。查看在途步骤：

```powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT id,job_id,output_name,claimed_at,lease_until FROM steps WHERE status='claimed' ORDER BY claimed_at;"
```

## 固定生产 canary

双通道基线与三通道候选必须使用相同模型、相同质量设置和同一代表性批次定义。两组按以下固定口径分别执行：

1. 保持候选窗口内至少 `3` 个 `ready` 步骤，避免队列不足掩盖并发能力。
2. 跳过前 `3` 个 terminal outputs 作为 warmup，不计入成功率和吞吐。
3. warmup 后收集恰好 `60` 个 terminal outputs，不多取也不少取；记录成功、失败、完成时间和脱敏凭据标识。
4. 成功率门槛为至少 `57/60`。
5. 吞吐从第 `1` 个到第 `60` 个 terminal output 的完成时间计算：`吞吐 = 59 /（第60个完成时间 - 第1个完成时间）`。三通道吞吐必须比双通道基线提升 `>=30%`。
6. 三通道候选窗口必须观察到 `activeWorkers` 峰值 `3`，并从脱敏请求日志确认三份凭据均被选择。

### Go

只有以下条件全部成立才可继续三通道生产配置：

- 恰好 `60` 个计量样本中至少 `57` 个成功。
- 三通道吞吐较双通道提升 `>=30%`。
- 队列在候选窗口保持 `>=3 ready`，且 `activeWorkers` 峰值为 `3`。
- 三个账号均通过管理面板/Management API 健康检查；若管理接口不可用，则三个 auth JSON 结构及 refresh token 存在性检查通过，并且 canary 日志确认三份凭据均被选择。
- runner 始终恰好一个，没有重复 step，也没有覆盖已成功结果。
- 任一凭据失败或出现重复 step 均直接判定不通过，不得用总体成功率抵消。

### No-Go

任一 Go 条件不满足即 No-Go：停止扩大三通道流量，按“回退步骤”设置 `CHANGYI_BRIDGE_MAX_WORKERS=2` 并重启唯一 runner。保存样本数、成功数、时间窗口、吞吐计算、峰值并发及脱敏账号选择证据；不得保存任何 token。

本隔离 worktree 不执行真实 canary、不领取真实任务，也不部署。真实 canary 必须在改动集成到目标分支、解决主工作区脏改动并完成部署后，由生产运维执行。

## 重试与线路恢复

只有 `408`、`429`、`500`、`502`、`503`、`504` 或明确标记为上游/限流的临时失败会自动重试一次，等待约 30 秒并带少量抖动。`400` 输入错误、`401`/`403` 授权错误、本地图片损坏、文件读取失败和已经重试过一次的步骤不会普通重试。

桥接启动时会从正在运行的 `ninja-mihomo.exe` 命令行读取运行配置，只在当前进程内取得 Mihomo 控制器地址和密钥。密钥不写入项目、日志或命令行。自动切换只操作 Clash/Mihomo 的 AI 平台选择组：

- 5 分钟内出现两次符合条件的网络故障后开始恢复。
- `unexpected EOF`、连接超时/重置及 HTTP `502`、`503`、`504` 可触发线路恢复；`400`、`401`、`403`、`429` 不触发。
- 候选节点按实际延迟排序，最多实测 3 个；失败节点冷却 30 分钟。
- 所有候选节点均失败时恢复原节点并停止领取新任务；允许在途任务结束。线路修复后只重启唯一 runner。

## 故障诊断

### `auth_blocked` 或 HTTP 401/403

不要普通重试。按 CLIProxy 既有流程逐一恢复三个 Codex 授权，只记录有效性结果，不记录令牌。确认本地 `/v1/models` 正常返回后，只重启唯一 runner；随后按逐账号健康流程验证三份凭据，并确认控制器容量恢复为 `mode=triple`。

### HTTP 429

该步骤约 30 秒后只重试一次。不要重复点击提交，也不要启动第二个 runner。持续出现时暂停新任务并检查账号额度和 CLIProxy 日志。

### HTTP 500、503 或 `unexpected EOF`

程序会独立重试该步骤一次，其余队列继续。频繁出现时检查 CLIProxy、网络、上游服务和线路恢复状态。

## 回退步骤

若固定三通道 canary 任一 Go 条件不满足，回退到双 worker：

1. 暂停新任务，允许当前在途任务结束。
2. 将 `CHANGYI_BRIDGE_MAX_WORKERS=2`。
3. 保持 runner 数量恰好为一个：停止唯一 runner，确认计数为 `0`，然后仅启动一次。
4. 确认新 runner 计数为 `1`、`maxWorkers=2`。两个通道健康时应为 `mode=dual`；保护性降为一个活动 worker 时可为 `mode=single_protection`。分别确认 D1 `claimed_count<=2` 和 heartbeat `activeWorkers<=2`；心跳可能滞后，不要求两者相等或互相比较。

不要通过并行保留旧 runner 与新 runner 完成回退。

## 重启后的核对清单

1. `python -u -m bridge.runner` 进程恰好一个。
2. 生产配置为 `CHANGYI_BRIDGE_MAX_WORKERS=3`、`CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY=true`；若已回退则明确记录 `MAX_WORKERS=2`。
3. 三个 CLIProxy Codex 授权有效，运维输出中没有令牌。
4. `MAX_WORKERS=3` 时，目标容量状态为 `mode=triple`，保护状态为 `dual_protection`、`single_protection` 或 `auth_blocked`；回退到 `MAX_WORKERS=2` 后，健康容量状态应为 `mode=dual`、`maxWorkers=2`，保护时可为 `mode=single_protection`。账号健康按管理面板/Management API 或规定的降级检查单独判定。
5. `activeWorkers` 表示当前在途数，并与 D1 的 `claimed_count` 一样不得超过当前容量上限；仅在队列饱和的三通道 canary 中要求观察到峰值 `3`。
6. 已成功结果没有被重新生成或覆盖。
