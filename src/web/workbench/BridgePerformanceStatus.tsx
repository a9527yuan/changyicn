import type { BridgeStatus } from "./service-status";
import type { TaskSummary } from "./types";

export type BridgePerformanceStatusProps = {
  bridge: BridgeStatus | null;
  task: TaskSummary;
  now?: () => number;
  compact?: boolean;
};

export function BridgePerformanceStatus({ bridge, task, now = Date.now, compact = false }: BridgePerformanceStatusProps) {
  const terminal = task.succeeded + task.failed;
  const successRate = terminal > 0 ? Math.round((task.succeeded / terminal) * 100) : null;
  const capacity = bridge?.online && bridge.activeWorkers > 0 ? bridge.activeWorkers : 1;
  const eta = task.averageSeconds === null
    ? null
    : ((task.pending + task.claimed) * task.averageSeconds) / capacity;
  const recoveryAt = bridge?.degradedUntil === null || bridge?.degradedUntil === undefined
    ? null
    : Date.parse(bridge.degradedUntil);
  const recoverySeconds = bridge?.online
    && !bridge.authBlocked
    && (bridge.mode === "single_protection" || bridge.mode === "dual_protection")
    && recoveryAt !== null
    && Number.isFinite(recoveryAt)
    ? Math.max(0, (recoveryAt - now()) / 1000)
    : null;
  const outputs = task.claimedOutputNames.slice(0, 2);
  const mode = modePresentation(bridge);
  const heartbeatCapacity = bridge?.online && !bridge.authBlocked && bridge.mode !== "auth_blocked"
    ? `通道 ${bridge.activeWorkers}/${bridge.maxWorkers}`
    : null;
  const recoveryTarget = recoveryTargetPresentation(bridge);
  const protectionReason = bridge
    && (bridge.mode === "single_protection" || bridge.mode === "dual_protection")
    && !bridge.authBlocked
    ? formatProtectionReason(bridge.degradeReason)
    : null;

  const Root = compact ? "span" : "div";

  return <Root className={`bridge-performance${compact ? " bridge-performance-compact" : ""}`}>
    <span className={`bridge-mode-pill ${mode.className}`}>{mode.label}</span>
    {heartbeatCapacity === null ? null : <span data-bridge-metric="capacity">{heartbeatCapacity}</span>}
    {protectionReason === null ? null : <span data-bridge-metric="protection-reason">{protectionReason}</span>}
    {successRate === null ? null : <span data-bridge-metric="success">成功率 {successRate}%</span>}
    {eta === null ? null : <span data-bridge-metric="eta">预计剩余 {formatDuration(eta)}</span>}
    {recoverySeconds === null ? null : <span data-bridge-metric="recovery">预计 {formatDuration(recoverySeconds)}后恢复{recoveryTarget}</span>}
    {outputs.length ? <span className="bridge-current-output">正在生成：{outputs.join("、")}</span> : null}
  </Root>;
}

function modePresentation(bridge: BridgeStatus | null) {
  if (!bridge) return { className: "bridge-mode-protection", label: "桥接状态暂不可用" };
  if (bridge.authBlocked || bridge.mode === "auth_blocked") {
    return { className: "bridge-mode-auth", label: "授权已失效，请重新授权" };
  }
  if (!bridge.online) return { className: "bridge-mode-auth", label: "桥接离线" };
  if (bridge.mode === "triple") return { className: "bridge-mode-triple", label: "高速模式：三通道" };
  if (bridge.mode === "dual") return { className: "bridge-mode-dual", label: "稳定模式：双通道" };
  if (bridge.mode === "dual_protection") {
    return { className: "bridge-mode-protection", label: "保护模式：双通道" };
  }
  if (bridge.mode === "single_protection") {
    return { className: "bridge-mode-protection", label: "保护模式：单通道" };
  }
  return { className: "bridge-mode-protection", label: "标准模式：单通道" };
}

function recoveryTargetPresentation(bridge: BridgeStatus | null) {
  if (!bridge) return "双通道";
  const targetWorkers = bridge.mode === "single_protection"
    ? Math.min(2, bridge.maxWorkers)
    : bridge.maxWorkers;
  if (targetWorkers === 3) return "三通道";
  if (targetWorkers === 2) return "双通道";
  return "单通道";
}

function formatProtectionReason(reason: string | null) {
  const value = reason?.trim();
  if (!value) return "临时保护";
  if (value === "rate_limit") return "限流保护";
  if (value === "upstream" || value === "timeout") return "上游异常";
  return "临时保护";
}

function formatDuration(value: number) {
  let seconds = Math.max(0, Math.ceil(value));
  const days = Math.floor(seconds / 86_400);
  seconds %= 86_400;
  const hours = Math.floor(seconds / 3_600);
  seconds %= 3_600;
  const minutes = Math.floor(seconds / 60);
  seconds %= 60;

  if (days > 0) return `${days}天${hours > 0 ? `${hours}小时` : ""}`;
  if (hours > 0) return `${hours}小时${minutes > 0 ? `${minutes}分` : ""}`;
  if (minutes > 0) return `${minutes}分${seconds > 0 ? `${seconds}秒` : ""}`;
  return `${seconds}秒`;
}
