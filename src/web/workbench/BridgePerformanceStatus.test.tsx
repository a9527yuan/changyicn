import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BridgePerformanceStatus } from "./BridgePerformanceStatus";
import type { BridgeStatus } from "./service-status";
import type { TaskSummary } from "./types";

const bridge = (overrides: Partial<BridgeStatus> = {}): BridgeStatus => ({
  online: true,
  lastHeartbeat: "2026-07-27T02:00:00.000Z",
  models: ["gpt-image-2"],
  mode: "dual",
  maxWorkers: 2,
  activeWorkers: 2,
  degradedUntil: null,
  degradeReason: null,
  authBlocked: false,
  ...overrides,
});

const task = (overrides: Partial<TaskSummary> = {}): TaskSummary => ({
  id: "job-1",
  displayName: "客厅批次",
  taskType: "sofa_pipeline",
  status: "running",
  total: 5,
  succeeded: 2,
  failed: 1,
  pending: 1,
  claimed: 1,
  averageSeconds: 90,
  claimedOutputNames: ["正面.png", "侧面.png", "远景.png"],
  queuePosition: null,
  createdAt: "2026-07-27T01:00:00.000Z",
  updatedAt: "2026-07-27T02:00:00.000Z",
  expiresAt: null,
  ...overrides,
});

afterEach(cleanup);

describe("BridgePerformanceStatus", () => {
  it("shows heartbeat-reported triple capacity and uses all three active workers for ETA", () => {
    render(<BridgePerformanceStatus
      bridge={bridge({ mode: "triple", maxWorkers: 3, activeWorkers: 3 })}
      task={task()}
    />);

    expect(screen.getByText("高速模式：三通道")).toHaveClass("bridge-mode-triple");
    expect(screen.getByText("高速模式：三通道")).not.toHaveClass("bridge-mode-dual");
    expect(screen.getByText("通道 3/3")).toHaveAttribute("data-bridge-metric", "capacity");
    expect(screen.getByText("预计剩余 1分")).toBeInTheDocument();
  });

  it("shows dual-channel protection details and uses heartbeat-reported active capacity", () => {
    const now = Date.parse("2026-07-27T02:00:00.000Z");
    render(<BridgePerformanceStatus
      bridge={bridge({
        mode: "dual_protection",
        maxWorkers: 3,
        activeWorkers: 2,
        degradedUntil: "2026-07-27T02:01:30.000Z",
        degradeReason: "rate_limit",
      })}
      task={task()}
      now={() => now}
    />);

    expect(screen.getByText("保护模式：双通道")).toBeInTheDocument();
    expect(screen.getByText("通道 2/3")).toHaveAttribute("data-bridge-metric", "capacity");
    expect(screen.getByText("预计剩余 1分30秒")).toBeInTheDocument();
    expect(screen.getByText("限流保护")).toHaveAttribute("data-bridge-metric", "protection-reason");
    expect(screen.getByText("预计 1分30秒后恢复三通道")).toHaveAttribute("data-bridge-metric", "recovery");
  });
  it("shows dual-channel throughput, success rate, ETA, and only two current outputs", () => {
    render(<BridgePerformanceStatus bridge={bridge()} task={task()} />);

    expect(screen.getByText("稳定模式：双通道")).toBeInTheDocument();
    expect(screen.getByText("成功率 67%")).toBeInTheDocument();
    expect(screen.getByText("预计剩余 1分30秒")).toBeInTheDocument();
    expect(screen.getByText(/正面\.png/)).toBeInTheDocument();
    expect(screen.getByText(/侧面\.png/)).toBeInTheDocument();
    expect(screen.queryByText(/远景\.png/)).not.toBeInTheDocument();
  });

  it("uses one-channel capacity in protection mode and shows a stable recovery countdown", () => {
    const now = Date.parse("2026-07-27T02:00:00.000Z");
    const status = bridge({
      mode: "single_protection",
      maxWorkers: 3,
      activeWorkers: 1,
      degradedUntil: "2026-07-27T02:01:30.000Z",
      degradeReason: "rate_limit",
    });
    const { rerender } = render(<BridgePerformanceStatus bridge={status} task={task()} now={() => now} />);

    expect(screen.getByText("保护模式：单通道")).toBeInTheDocument();
    expect(screen.getByText("预计剩余 3分")).toBeInTheDocument();
    expect(screen.getByText("预计 1分30秒后恢复双通道")).toBeInTheDocument();

    rerender(<BridgePerformanceStatus bridge={status} task={task()} now={() => now + 120_000} />);
    expect(screen.getByText("预计 0秒后恢复双通道")).toBeInTheDocument();
    expect(screen.queryByText(/预计 -/)).not.toBeInTheDocument();
  });

  it.each([
    ["rate_limit", "限流保护"],
    ["upstream", "上游异常"],
    ["timeout", "上游异常"],
    ["temporary_safety", "临时保护"],
  ])("explains protection reason %s safely", (degradeReason, expected) => {
    render(<BridgePerformanceStatus
      bridge={bridge({ mode: "single_protection", degradeReason })}
      task={task()}
    />);

    expect(screen.getByText(expected)).toHaveAttribute("data-bridge-metric", "protection-reason");
    if (degradeReason === "temporary_safety") {
      expect(screen.queryByText(degradeReason)).not.toBeInTheDocument();
    }
  });

  it.each([
    bridge({ mode: "auth_blocked", authBlocked: false, degradedUntil: "2026-07-27T02:01:30.000Z" }),
    bridge({ mode: "single_protection", authBlocked: true, degradeReason: "rate_limit", degradedUntil: "2026-07-27T02:01:30.000Z" }),
  ])("prioritizes the authorization failure state", (status) => {
    render(<BridgePerformanceStatus bridge={status} task={task()} />);
    expect(screen.getByText("授权已失效，请重新授权")).toBeInTheDocument();
    expect(screen.queryByText(/^通道 \d+\/\d+$/)).not.toBeInTheDocument();
    expect(screen.queryByText("限流保护")).not.toBeInTheDocument();
    expect(document.querySelector('[data-bridge-metric="recovery"]')).not.toBeInTheDocument();
  });

  it("omits success rate without terminal work and ETA without an average", () => {
    render(<BridgePerformanceStatus bridge={bridge()} task={task({ succeeded: 0, failed: 0, averageSeconds: null })} />);
    expect(screen.queryByText(/成功率/)).not.toBeInTheDocument();
    expect(screen.queryByText(/预计剩余/)).not.toBeInTheDocument();
  });

  it("uses inline phrasing markup in compact mode", () => {
    const { container } = render(<BridgePerformanceStatus bridge={bridge()} task={task()} compact />);
    expect(container.firstElementChild?.tagName).toBe("SPAN");
  });
  it("renders offline and unavailable states safely without controls", () => {
    const { rerender } = render(<BridgePerformanceStatus bridge={bridge({ online: false, mode: "single_protection", activeWorkers: 0, degradedUntil: "2026-07-27T02:01:30.000Z" })} task={task()} />);
    expect(screen.getByText("桥接离线")).toBeInTheDocument();
    expect(document.querySelector('[data-bridge-metric="recovery"]')).not.toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);

    rerender(<BridgePerformanceStatus bridge={null} task={task()} compact />);
    expect(screen.getByText("桥接状态暂不可用")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
