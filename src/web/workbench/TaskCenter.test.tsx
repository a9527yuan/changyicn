import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskCenter } from "./TaskCenter";
import type { TaskDetail, TaskSummary } from "./types";

const summary = (overrides: Partial<TaskSummary> = {}): TaskSummary => ({
  id: "job-1", displayName: "客厅批次", taskType: "sofa_pipeline", status: "running",
  total: 5, succeeded: 2, failed: 1, pending: 1, claimed: 1, queuePosition: null,
  createdAt: "2026-07-24T08:00:00.000Z", updatedAt: "2026-07-25T08:00:00.000Z", expiresAt: null,
  ...overrides,
});
const detail = (status: TaskDetail["status"] = "running"): TaskDetail => ({
  id: "job-1", displayName: "客厅批次", taskType: "sofa_pipeline", status,
  steps: [{ id: "step-failed", outputName: "front.png", kind: "front", status: "failed", error: "生成失败" }],
});
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; };

beforeEach(() => { Object.defineProperty(document, "hidden", { configurable: true, value: false }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("TaskCenter", () => {
  it("filters real tasks, keeps terminal tasks visible, and restores selection", async () => {
    const rows = [summary(), summary({ id: "done", displayName: "已完成任务", status: "completed", taskType: "image_generation", pending: 0, claimed: 0, failed: 0, succeeded: 4, total: 4 })];
    const api = { listTasks: vi.fn().mockResolvedValue(rows), getTask: vi.fn().mockResolvedValue(detail("completed")), controlJob: vi.fn(), retryStep: vi.fn() };
    const onSelectTask = vi.fn();
    render(<TaskCenter api={api} initialTaskId="done" onSelectTask={onSelectTask} onViewResults={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "已完成任务" })).toBeInTheDocument();
    expect(api.getTask).toHaveBeenCalledWith("done", expect.any(AbortSignal));
    expect(screen.getByRole("button", { name: /已完成任务/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("任务类型"), { target: { value: "sofa_pipeline" } });
    expect(screen.queryByRole("button", { name: /已完成任务/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("任务类型"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "客厅" } });
    expect(screen.getByRole("button", { name: /客厅批次/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /已完成任务/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /客厅批次/ }));
    expect(onSelectTask).toHaveBeenCalledWith("job-1");
  });

  it("polls every ten seconds without overlap, pauses while hidden, resumes immediately, and aborts on unmount", async () => {
    vi.useFakeTimers();
    const first = deferred<TaskSummary[]>();
    const api = { listTasks: vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue([]), getTask: vi.fn(), controlJob: vi.fn(), retryStep: vi.fn() };
    const view = render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    expect(api.listTasks).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(api.listTasks).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve([]); await first.promise; });
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(api.listTasks).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(api.listTasks).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => undefined);
    expect(api.listTasks).toHaveBeenCalledTimes(3);

    const signal = api.listTasks.mock.calls[2][1] as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(api.listTasks).toHaveBeenCalledTimes(3);
  });

  it("uses real task and step ids for controls and retry, refreshes immediately, and blocks double clicks", async () => {
    const operation = deferred<unknown>();
    const api = {
      listTasks: vi.fn().mockResolvedValue([summary()]), getTask: vi.fn().mockResolvedValue(detail()),
      controlJob: vi.fn().mockReturnValue(operation.promise), retryStep: vi.fn().mockResolvedValue({ id: "step-failed", status: "pending" }),
    };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    const panel = await screen.findByLabelText("任务详情");
    const pause = within(panel).getByRole("button", { name: "暂停" });
    fireEvent.click(pause); fireEvent.click(pause);
    expect(api.controlJob).toHaveBeenCalledTimes(1);
    expect(api.controlJob).toHaveBeenCalledWith("job-1", "pause");
    expect(pause).toBeDisabled();
    await act(async () => { operation.resolve({ status: "paused" }); await operation.promise; });
    await waitFor(() => expect(api.listTasks).toHaveBeenCalledTimes(2));
    fireEvent.click(within(panel).getByRole("button", { name: /重试 front.png/ }));
    await waitFor(() => expect(api.retryStep).toHaveBeenCalledWith("job-1", "step-failed", "sofa_pipeline"));
    expect(api.getTask.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ["queued", "暂停", "pause"], ["paused", "继续", "resume"], ["running", "停止", "stop"],
  ] as const)("sends %s controls through the live API", async (status, label, action) => {
    const row = summary({ status });
    const api = { listTasks: vi.fn().mockResolvedValue([row]), getTask: vi.fn().mockResolvedValue(detail(status)), controlJob: vi.fn().mockResolvedValue({ status }), retryStep: vi.fn() };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: label }));
    await waitFor(() => expect(api.controlJob).toHaveBeenCalledWith("job-1", action));
    cleanup();
  });
});
