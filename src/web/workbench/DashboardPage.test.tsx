import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DashboardPage } from "./DashboardPage";
import type { TaskSummary } from "./types";

const task = (overrides: Partial<TaskSummary>): TaskSummary => ({
  id: "task-1", displayName: "真实批次", taskType: "sofa_pipeline", status: "running",
  total: 10, succeeded: 4, failed: 0, pending: 5, claimed: 1,
  averageSeconds: null, claimedOutputNames: [], queuePosition: null,
  createdAt: "2026-07-25T01:00:00.000Z", updatedAt: "2026-07-25T02:00:00.000Z", expiresAt: null,
  ...overrides,
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("DashboardPage", () => {
  it("aggregates live tasks and routes quick entries and recent task selection", async () => {
    const tasks = [
      task({ id: "run", displayName: "真实批次", status: "running" }),
      task({ id: "queue", displayName: "排队批次", status: "queued", queuePosition: 3 }),
      task({ id: "done", displayName: "今日完成", status: "completed", succeeded: 10, pending: 0, claimed: 0, updatedAt: "2026-07-25T05:00:00.000Z" }),
      task({ id: "bad", displayName: "失败批次", status: "failed", failed: 2, pending: 0, claimed: 0 }),
    ];
    const api = { listTasks: vi.fn().mockResolvedValue(tasks) };
    const onCreate = vi.fn(); const onOpenTask = vi.fn();
    render(<DashboardPage api={api} now={() => Date.parse("2026-07-25T12:00:00.000Z")} onCreate={onCreate} onOpenTask={onOpenTask} />);

    expect(screen.getByRole("status")).toHaveTextContent("正在读取任务");
    const stats = await screen.findByLabelText("任务概览");
    expect(within(stats).getByText("运行中").nextSibling).toHaveTextContent("1");
    expect(within(stats).getByText("排队中").nextSibling).toHaveTextContent("1");
    expect(within(stats).getByText("今日完成").nextSibling).toHaveTextContent("1");
    expect(within(stats).getByText("失败").nextSibling).toHaveTextContent("1");
    expect(screen.getByText("真实批次")).toBeInTheDocument();
    expect(screen.queryByText("演示任务")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /批量洗图/ }));
    fireEvent.click(screen.getByRole("button", { name: /提示词生图/ }));
    fireEvent.click(screen.getByRole("button", { name: /参考图编辑/ }));
    fireEvent.click(screen.getByRole("button", { name: /真实批次/ }));
    expect(onCreate).toHaveBeenNthCalledWith(1, "batch");
    expect(onCreate).toHaveBeenNthCalledWith(2, "generate");
    expect(onCreate).toHaveBeenNthCalledWith(3, "reference");
    expect(onOpenTask).toHaveBeenCalledWith("run");
  });

  it("shows a truthful connection error, retries, and then renders the real empty state", async () => {
    const api = { listTasks: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([]) };
    render(<DashboardPage api={api} now={() => Date.now()} onCreate={vi.fn()} onOpenTask={vi.fn()} />);

    expect(await screen.findByText("连接中断")).toBeInTheDocument();
    expect(screen.queryByText("在线")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("还没有任务")).toBeInTheDocument();
    await waitFor(() => expect(api.listTasks).toHaveBeenCalledTimes(2));
  });
});
