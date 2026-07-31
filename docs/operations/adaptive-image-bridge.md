# GPT 固定双通道生图桥接运维手册

本手册只操作本地桥接进程与桥接状态。不要把 `CHANGYI_BRIDGE_KEY`、`CLI_PROXY_API_KEY` 或网站密码写入脚本、文档和命令历史。

## 生产配置

两个启动入口都固定使用：

- `CLI_PROXY_IMAGE_MODEL=gpt-image-2`
- `CHANGYI_BRIDGE_MAX_WORKERS=2`
- `CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY=false`
- `CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS=1800`（没有外部设置时）

所有图片步骤直接调用 GPT Image 2，不再先调用 Gemini，也没有模型回退。任务中遗留的旧模型字段不会改变生产路由。

每个参考图在上传前只在内存中处理：最长边超过 2048 像素时等比缩小，并校正 EXIF 方向；不会修改、移动或覆盖用户原图，也不会写入临时预处理文件。

## 启动与重启

生产环境必须恰好运行一个 `bridge.runner` 进程。双通道由该进程内部的两个 worker 提供，禁止通过启动两个 runner 实现。

在项目根目录检查进程：

```powershell
$bridges = Get-CimInstance Win32_Process |
  Where-Object {
    $_.Name -eq "python.exe" -and
    $_.CommandLine -match "\-u\s+\-m\s+bridge\.runner"
  }
$bridges | Select-Object ProcessId, ParentProcessId, CommandLine
($bridges | Measure-Object).Count
```

首次启动前计数应为 `0`。连接信息由当前用户环境提供，然后只运行一次：

```powershell
& .\scripts\start-image-bridge.ps1
```

也可从命令提示符运行：

```bat
bridge\run_bridge.bat
```

重启时，只停止命令行为 `python -u -m bridge.runner` 的进程，确认计数为 `0` 后再启动一次。不要停止 CLIPROXY 或其他 Python 程序。

## 查看运行状态

登录 `https://app.changyicn.com/`，在“结果”页查看桥接状态。正常状态应满足：

- `mode=dual`
- `maxWorkers=2`
- `activeWorkers` 在 `0` 到 `2` 之间
- 最近心跳持续更新
- 本机只有一个 runner 进程

使用 D1 检查在途数量：

```powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT COUNT(*) AS claimed_count FROM steps WHERE status='claimed';"
```

`claimed_count` 应在 `0` 到 `2` 之间。查看在途步骤：

```powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT id,job_id,output_name,claimed_at,lease_until FROM steps WHERE status='claimed' ORDER BY claimed_at;"
```

## 重试规则

只有 `408`、`429`、`500`、`502`、`503`、`504` 或明确标记为上游/限流的临时失败会自动重试一次。重试等待约 30 秒并带少量抖动。

以下错误不会自动重试：

- `400` 输入或参数错误
- `401`、`403` 授权错误
- 本地图片损坏、文件读取失败
- 未分类的本地错误
- 已经重试过一次的步骤

单步最终失败不会终止其他步骤。已经成功的结果保持成功，不会因失败步骤而重新生成。

## 自动切换生图线路

桥接启动时会从正在运行的 `ninja-mihomo.exe` 命令行读取运行配置，只在当前进程内取得 Mihomo 控制器地址和密钥。密钥不会写入项目、日志或命令行。自动切换只操作 Clash/Mihomo 的 AI 平台选择组，不会改变其他代理组。

- 5 分钟内出现两次符合条件的网络故障后开始恢复。
- 符合条件的故障包括 `unexpected EOF`、连接超时/重置，以及 HTTP `502`、`503`、`504`。
- `400`、`401`、`403`、`429` 不会触发线路切换。
- 候选节点按实际延迟排序，最多实测 3 个节点。
- 实测失败的节点冷却 30 分钟，冷却期内不重复选择。
- 如果所有候选节点都失败，程序恢复原节点并停止领取新任务；已经在处理的任务允许结束。修复线路后重启唯一的桥接进程。

## 每分钟一张的验收口径

生产配置仍固定为 GPT Image 2、两个 worker，不通过增加并发实现提速。吞吐量以最近 10 个真实成功步骤的完成时间为准：

```text
平均完成间隔 =（第 10 个完成时间 - 第 1 个完成时间）/ 9
```

只有收集满 10 个成功样本后才判断是否达标；平均完成间隔不超过 60 秒即达到“批量平均每分钟至少完成一张”。单次 API 用时仅用于诊断，不代表批量吞吐。模型探测、心跳和线路试探不会计入该指标。

## 故障诊断

### HTTP 429

表示上游限流。该步骤约 30 秒后只重试一次；不要重复点击提交，也不要启动第二个 runner。若持续出现，暂停新任务并检查账号额度和 CLIPROXY 日志。

### HTTP 500、503 或 `unexpected EOF`

表示上游或连接临时中断。程序会独立重试该步骤一次，其余队列继续。频繁出现时检查 CLIPROXY 进程、网络和上游服务状态。

### 授权错误

`401`、`403` 不会普通重试。按 CLIPROXY 既有流程重新授权，确认本地 `/v1/models` 正常返回后，只重启一个桥接进程。

## 重启后的核对清单

1. `python -u -m bridge.runner` 进程恰好一个。
2. 网站显示 GPT Image 2 固定双通道。
3. 桥接状态为 `mode=dual`、`maxWorkers=2`。
4. `activeWorkers` 和 D1 的 `claimed_count` 都不超过 `2`。
5. 已成功结果没有被重新生成或覆盖。
