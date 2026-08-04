# Bridge Auto-Recovery Design

## Goal

Keep the local image bridge available without manual restarts. A temporary
network, proxy, upstream, or process failure must not lose queued work or
regenerate successful images.

## Scope

- Enable and harden the existing `Changyi-AutoRepair` scheduled task.
- Make the bridge and CLIProxy start at Windows logon and restart after a
  crash.
- Do not stop either service when Windows switches to battery power.
- Check both process existence and the remote bridge heartbeat once per
  minute.
- Restart only the unhealthy component and use a cooldown to avoid restart
  loops.
- Preserve successful steps. Retry only incomplete transient failures.

## Health Model

The bridge is healthy only when all of these conditions hold:

1. `cli-proxy-api.exe` is running and the local `/v1/models` endpoint responds
   (HTTP 200 or HTTP 401 both prove the HTTP service is alive).
2. One `bridge.runner` process is running.
3. The production bridge status reports a fresh heartbeat.

If the website cannot be queried temporarily, the repair task must not restart
a healthy local process immediately. It first retries the health check and
uses local process/API evidence. This prevents Cloudflare or DNS incidents from
causing restart storms.

## Recovery Rules

- Missing CLIProxy: start the existing `Changyi-CLIProxy` task.
- Missing bridge process: start the existing `Changyi-ImageBridge` task.
- Stale heartbeat with live processes: restart only the bridge after two
  consecutive failed checks.
- Repeated restart: enforce a five-minute cooldown and write a local log entry.
- Authentication failures and invalid reference images are not infinite
  retries; they pause for user action.
- EOF, timeout, 408, 429, 500, 502, 503, and 504 remain pending with backoff
  until they succeed or the user stops the task.

## Task Preservation

Restarting the bridge does not clear the database. Claimed work is recovered
after its lease expires. Existing successful result keys remain untouched, so
the scheduler resumes only missing steps.

## Windows Configuration

The three scheduled tasks use logon triggers, `StartWhenAvailable`, no battery
stop condition, and restart-on-failure. `Changyi-AutoRepair` is enabled and
runs every minute. All service windows remain hidden.

## Observability

The repair script writes timestamped, credential-free events to a bounded
local log: health result, detected fault, action, cooldown, and recovery. It
must never log API keys, bridge keys, cookies, or proxy secrets.

## Verification

- Unit tests cover health classification, two-strike restart, cooldown,
  credential redaction, and transient-versus-terminal retry decisions.
- Script tests confirm battery-safe scheduled-task settings and the one-minute
  repair trigger.
- Manual verification stops the bridge process, observes automatic recovery,
  and confirms a fresh production heartbeat without altering successful
  results.

