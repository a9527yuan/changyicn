# GPT 自适应三通道生图桥接运维手册

本手册只操作本地桥接进程与桥接状态。生产环境必须恰好运行一个 `bridge.runner`；三个通道由这一个进程内部的 worker 提供，禁止通过启动多个 runner 扩容。

不要把 `CHANGYI_BRIDGE_KEY`、`CLI_PROXY_API_KEY`、CLIProxy Codex 授权令牌或网站密码写入脚本、文档、日志和命令历史。

## 生产配置

两个启动入口均应使用：

- `CLI_PROXY_IMAGE_MODEL=gpt-image-2`
- `CHANGYI_BRIDGE_MAX_WORKERS=3`
- `CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY=true`
- `CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS=1800`（没有外部设置时）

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

## 运行模式

登录 `https://app.changyicn.com/`，在“结果”页查看桥接状态。`CHANGYI_BRIDGE_MAX_WORKERS=3` 的三通道目标配置中，状态的 `mode` 应为以下之一：

- `triple`：三个通道均可用，目标生产模式，`maxWorkers=3`。
- `dual_protection`：一个通道不健康，保护性降为两个活动 worker。
- `single_protection`：仅一个通道健康，保护性降为一个活动 worker。
- `auth_blocked`：授权不足或无有效授权；停止领取新任务，先修复授权。

无论处于哪种模式，本机都必须恰好只有一个 runner。最近心跳应持续更新，`activeWorkers` 不得超过当前可用通道数或配置上限。

使用 D1 检查在途数量：

```powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT COUNT(*) AS claimed_count FROM steps WHERE status='claimed';"
```

正常三通道时 `claimed_count` 应在 `0` 到 `3` 之间；保护模式下不得超过相应活动 worker 数。查看在途步骤：

```powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT id,job_id,output_name,claimed_at,lease_until FROM steps WHERE status='claimed' ORDER BY claimed_at;"
```

## 监控与验收

生产 canary 的最低验收条件为：

- 通道健康度为 `3/3`，并稳定处于 `mode=triple`。
- 真实任务成功率 `>=95%`；统计窗口、样本数、成功数和失败数必须一并记录。
- 与同一任务类型、同等输入规模和相近时间窗口的双通道基线相比，吞吐提升 `>=30%`。
- runner 进程数始终为 `1`，且没有重复领取或覆盖已成功结果。

吞吐按单位时间内真实成功步骤数计算；模型探测、心跳、授权检查和线路试探不计入。单次 API 用时只用于诊断，不能替代批量吞吐对比。

本隔离 worktree 不执行真实 canary、不领取真实任务，也不部署。真实 canary 必须在改动集成到目标分支、解决主工作区脏改动并完成部署后，由生产运维按上述条件执行。

## 重试与线路恢复

只有 `408`、`429`、`500`、`502`、`503`、`504` 或明确标记为上游/限流的临时失败会自动重试一次，等待约 30 秒并带少量抖动。`400` 输入错误、`401`/`403` 授权错误、本地图片损坏、文件读取失败和已经重试过一次的步骤不会普通重试。

桥接启动时会从正在运行的 `ninja-mihomo.exe` 命令行读取运行配置，只在当前进程内取得 Mihomo 控制器地址和密钥。密钥不写入项目、日志或命令行。自动切换只操作 Clash/Mihomo 的 AI 平台选择组：

- 5 分钟内出现两次符合条件的网络故障后开始恢复。
- `unexpected EOF`、连接超时/重置及 HTTP `502`、`503`、`504` 可触发线路恢复；`400`、`401`、`403`、`429` 不触发。
- 候选节点按实际延迟排序，最多实测 3 个；失败节点冷却 30 分钟。
- 所有候选节点均失败时恢复原节点并停止领取新任务；允许在途任务结束。线路修复后只重启唯一 runner。

## 故障诊断

### `auth_blocked` 或 HTTP 401/403

不要普通重试。按 CLIProxy 既有流程逐一恢复三个 Codex 授权，只记录有效性结果，不记录令牌。确认本地 `/v1/models` 正常返回后，只重启唯一 runner，并检查是否恢复为 `3/3` 和 `mode=triple`。

### HTTP 429

该步骤约 30 秒后只重试一次。不要重复点击提交，也不要启动第二个 runner。持续出现时暂停新任务并检查账号额度和 CLIProxy 日志。

### HTTP 500、503 或 `unexpected EOF`

程序会独立重试该步骤一次，其余队列继续。频繁出现时检查 CLIProxy、网络、上游服务和线路恢复状态。

## 回退步骤

若三通道 canary 未达到 `3/3`、成功率 `>=95%` 或相对双通道吞吐提升 `>=30%`，回退到双 worker：

1. 暂停新任务，允许当前在途任务结束。
2. 将 `CHANGYI_BRIDGE_MAX_WORKERS=2`。
3. 保持 runner 数量恰好为一个：停止唯一 runner，确认计数为 `0`，然后仅启动一次。
4. 确认新 runner 计数为 `1`、`maxWorkers=2`。两个通道健康时应为 `mode=dual`；保护性降为一个活动 worker 时可为 `mode=single_protection`。D1 在途数量不得超过当前活动 worker 数，且最多为 `2`。

不要通过并行保留旧 runner 与新 runner 完成回退。

## 重启后的核对清单

1. `python -u -m bridge.runner` 进程恰好一个。
2. 生产配置为 `CHANGYI_BRIDGE_MAX_WORKERS=3`、`CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY=true`；若已回退则明确记录 `MAX_WORKERS=2`。
3. 三个 CLIProxy Codex 授权有效，运维输出中没有令牌。
4. `MAX_WORKERS=3` 时，正常状态为 `3/3`、`mode=triple`，保护状态为 `dual_protection`、`single_protection` 或 `auth_blocked`；回退到 `MAX_WORKERS=2` 后，健康状态应为 `mode=dual`、`maxWorkers=2`，保护时可为 `mode=single_protection`。
5. `activeWorkers` 和 D1 的 `claimed_count` 不超过当前模式上限。
6. 已成功结果没有被重新生成或覆盖。
