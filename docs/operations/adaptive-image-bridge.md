# 自适应生图桥接运维手册

本手册只操作本地桥接进程与桥接状态。不要把 `CHANGYI_BRIDGE_KEY`、`CLI_PROXY_API_KEY` 或网站密码写入脚本、文档和命令历史。

## 启动一次

在项目根目录打开 PowerShell。先确认没有正在运行的桥接：

```powershell
$bridges = Get-CimInstance Win32_Process |
  Where-Object {
    $_.Name -eq "python.exe" -and
    $_.CommandLine -match "\-u\s+\-m\s+bridge\.runner"
  }
$bridges | Select-Object ProcessId, ParentProcessId, CommandLine
($bridges | Measure-Object).Count
```

计数必须为 `0` 才能启动。所需连接信息应预先通过当前用户环境提供，然后只运行一次：

```powershell
& .\scripts\start-image-bridge.ps1
```

也可从命令提示符只运行一次：

```bat
bridge\run_bridge.bat
```

两个入口在环境变量为空时使用以下安全默认值：

- `CHANGYI_BRIDGE_MAX_WORKERS=2`
- `CHANGYI_BRIDGE_REQUEST_TIMEOUT_SECONDS=1800`
- `CHANGYI_BRIDGE_ADAPTIVE_CONCURRENCY=true`
- `CLI_PROXY_IMAGE_MODEL=gpt-image-2`（仅作为 Gemini 临时失败时的单步备用）

## 图片模型路由

每个图片步骤都从 `gemini-3.1-flash-image` 开始，不读取任务中旧模型作为主通道。只有 Gemini 返回 `408`、`429`、`500`、`502`、`503`、`504`、网络超时/断连，或响应没有有效图片时，才用 `gpt-image-2` 重试当前步骤一次。下一张图片仍重新从 Gemini 开始。

`400`、`401`、`403`、本地输入校验失败以及文件读写失败不会切换 GPT。这样可以避免错误参数或失效授权造成双重无效调用。

启动后再次执行进程检查。计数必须等于 `1`；不要通过启动两个桥接进程实现双通道。

## 查看运行状态

登录 `https://app.changyicn.com/`，进入“结果”页查看桥接状态。页面使用当前登录会话读取 `/api/bridge/status`，无需也不应在地址栏或命令中附带密钥。

重点检查：

- `稳定加速：双通道`：正常运行，最多两个工作通道。
- `保护模式：单通道`：暂时降为一个通道，并显示原因和恢复倒计时。
- `授权已失效，请重新授权`：已停止领取新任务，需先恢复授权。
- 最近心跳应持续更新，活动通道数应为 `0` 到 `2`。

## 检查 D1 在途数量

从项目根目录运行：

```powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT COUNT(*) AS claimed_count FROM steps WHERE status='claimed';"
```

`claimed_count` 必须在 `0` 到 `2` 之间。需要查看在途步骤时运行：

```powershell
npx.cmd wrangler d1 execute changyicn-sofa-pipeline --remote --command "SELECT id,job_id,output_name,claimed_at,lease_until FROM steps WHERE status='claimed' ORDER BY claimed_at;"
```

如果数量大于 `2`，不要继续启动新桥接；先确认是否存在多个 runner 进程，并按下方回退步骤切换为单通道。

## 回退为单通道并重启

在启动桥接的同一用户环境中设置：

```powershell
$env:CHANGYI_BRIDGE_MAX_WORKERS = "1"
```

先列出并确认目标进程，只停止命令行为 `python -u -m bridge.runner` 的桥接：

```powershell
$bridges = Get-CimInstance Win32_Process |
  Where-Object {
    $_.Name -eq "python.exe" -and
    $_.CommandLine -match "\-u\s+\-m\s+bridge\.runner"
  }
$bridges | Select-Object ProcessId, ParentProcessId, CommandLine
$bridges | ForEach-Object { Stop-Process -Id $_.ProcessId }
```

确认进程计数回到 `0` 后，只启动一次：

```powershell
& .\scripts\start-image-bridge.ps1
```

再次检查进程计数为 `1`，并在登录后的“结果”页确认最大通道数为 `1`。单通道回退不会删除任务或覆盖已经成功的结果。

恢复自适应双通道时，将 `CHANGYI_BRIDGE_MAX_WORKERS` 改回 `2`，用同一流程重启，并确认页面状态和 D1 在途数量。

## 故障诊断

### HTTP 429

一次 `429` 就会进入 `保护模式：单通道`。确认页面显示降速原因与恢复倒计时，且只有一个新任务继续领取。不要启动第二个 runner，也不要通过频繁切换代理节点绕过保护。保护期结束且连续成功后会自动恢复双通道。

### HTTP 500

`500` 按临时上游错误处理，失败步骤会延迟后独立重试，不应阻塞整条队列。十分钟内出现两次临时错误时会进入单通道保护。检查 CLIPROXY 日志、上游服务状态和网络连接；不要手动重复提交已经成功的步骤。

### `unexpected EOF`

这表示上游连接在响应完成前关闭，按临时错误处理。先检查 CLIPROXY 进程和网络是否稳定，再查看页面中的保护原因、恢复倒计时和最近心跳。若频繁出现，保持或回退单通道，保留错误证据后再恢复双通道。

### 授权阻断

`401`、`403` 或明确的授权错误会进入授权阻断，不进行普通自动重试，也不再领取新任务。按 CLIPROXY 的既有授权流程重新授权账号，确认本地 `/v1/models` 可正常返回后，按本手册停止并只重启一个桥接。登录网站“结果”页确认授权提示消失、心跳恢复，再继续任务。

## 重启后的核对清单

1. `python -u -m bridge.runner` 进程恰好一个。
2. 登录后的“结果”页心跳持续更新。
3. 页面最大通道数符合当前配置：正常为 `2`，回退为 `1`。
4. D1 的 `claimed_count` 不超过 `2`。
5. 已成功结果没有被重新生成或覆盖。
