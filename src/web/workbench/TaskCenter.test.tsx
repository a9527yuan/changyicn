import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatTaskCreatedAt, TaskCenter } from "./TaskCenter";
import type { BridgeStatus } from "./service-status";
import type { TaskDetail, TaskSummary } from "./types";

const summary = (overrides: Partial<TaskSummary> = {}): TaskSummary => ({
  id: "job-1", displayName: "客厅批次", taskType: "sofa_pipeline", status: "running",
  total: 5, succeeded: 2, failed: 1, pending: 1, claimed: 1,
  averageSeconds: null, claimedOutputNames: [], queuePosition: null,
  createdAt: "2026-07-24T08:00:00.000Z", updatedAt: "2026-07-25T08:00:00.000Z", expiresAt: null,
  ...overrides,
});
const detail = (status: TaskDetail["status"] = "running"): TaskDetail => ({
  id: "job-1", displayName: "客厅批次", createdAt: "2026-07-24T08:00:00.000Z", taskType: "sofa_pipeline", status,
  steps: [{ id: "step-failed", outputName: "front.png", kind: "front", status: "failed", error: "生成失败" }],
});
const taskCreatedLabel = "2026/07/24 16:00";
const laterTaskCreatedLabel = "2026/07/25 17:30";
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (reason?: unknown) => void; const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };
const defaultBridgeStatus: BridgeStatus = {
  online: true,
  lastHeartbeat: "2026-07-27T02:00:00.000Z",
  models: ["gpt-image-2"],
  mode: "dual",
  maxWorkers: 2,
  activeWorkers: 2,
  degradedUntil: null,
  degradeReason: null,
  authBlocked: false,
};
beforeEach(() => { Object.defineProperty(document, "hidden", { configurable: true, value: false }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("TaskCenter", () => {
  it("labels every task by its Asia/Shanghai creation time instead of hidden display names", async () => {
    expect(formatTaskCreatedAt("2026-07-24T08:00:00.000Z")).toBe("2026/07/24 16:00");
    expect(formatTaskCreatedAt("2026-07-25T09:30:00.000Z")).toBe("2026/07/25 17:30");
    const firstCreatedLabel = "2026/07/24 16:00";
    const secondCreatedLabel = "2026/07/25 17:30";
    const rows = [
      summary({ displayName: "不应显示的旧名称" }),
      summary({ id: "job-2", displayName: "另一个旧名称", createdAt: "2026-07-25T09:30:00.000Z" }),
    ];
    const api = { getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus), listTasks: vi.fn().mockResolvedValue(rows), getTask: vi.fn(), controlJob: vi.fn(), retryStep: vi.fn() };
    render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    expect(await screen.findByRole("button", { name: new RegExp(firstCreatedLabel) })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: new RegExp(secondCreatedLabel) })).toBeInTheDocument();
    expect(screen.queryByText("不应显示的旧名称")).not.toBeInTheDocument();
    expect(screen.queryByText("另一个旧名称")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("日期或任务 ID")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "2026/07/25" } });
    expect(screen.queryByRole("button", { name: new RegExp(firstCreatedLabel) })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: new RegExp(secondCreatedLabel) })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: "job-1" } });
    expect(screen.getByRole("button", { name: new RegExp(firstCreatedLabel) })).toBeInTheDocument();
  });

  it("formats midnight with h23 and gives invalid dates a stable fallback", () => {
    expect(formatTaskCreatedAt("2026-07-24T16:00:00.000Z")).toBe("2026/07/25 00:00");
    expect(formatTaskCreatedAt("not-a-date")).toBe("未知创建时间");
  });

  it("uses stable ID labels for invalid task timestamps across list controls and detail", async () => {
    const rows = [
      summary({ id: "bad-1", displayName: "旧名称一", createdAt: "invalid-one" }),
      summary({ id: "bad-2", displayName: "旧名称二", createdAt: "invalid-two" }),
    ];
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue(rows),
      getTask: vi.fn().mockImplementation((id: string) => Promise.resolve({ ...detail(), id, displayName: `旧名称 ${id}`, createdAt: "invalid-detail" })),
      controlJob: vi.fn(), retryStep: vi.fn(), deleteTask: vi.fn(),
    };
    render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    expect(await screen.findByText("任务 bad-1")).toBeInTheDocument();
    expect(screen.getByText("任务 bad-2")).toBeInTheDocument();
    expect(screen.queryByText("未知创建时间")).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择任务 任务 bad-1（bad-1）" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "选择任务 任务 bad-2（bad-2）" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "任务 bad-1（bad-1）进度" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "任务 bad-2（bad-2）进度" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "任务 bad-2（bad-2），运行中" }));
    expect(await screen.findByRole("heading", { name: "任务 bad-2" })).toBeInTheDocument();
  });
  it("keeps a deep-linked detail label when its task is absent from the list", async () => {
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockRejectedValue(new Error("list unavailable")),
      getTask: vi.fn().mockResolvedValue({ ...detail("completed"), displayName: "不应显示的旧名称", createdAt: "2026-07-25T09:30:00.000Z" }),
      controlJob: vi.fn(), retryStep: vi.fn(),
    };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: laterTaskCreatedLabel })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "任务详情" })).not.toBeInTheDocument();
    expect(screen.queryByText("不应显示的旧名称")).not.toBeInTheDocument();
  });

  it("uses the stable task ID label when neither list nor detail has a valid creation time", async () => {
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue([]),
      getTask: vi.fn().mockResolvedValue({ ...detail("completed"), displayName: "不应显示的旧名称", createdAt: "invalid-detail-date" }),
      controlJob: vi.fn(), retryStep: vi.fn(),
    };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "任务 job-1" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "任务详情" })).not.toBeInTheDocument();
    expect(screen.queryByText("不应显示的旧名称")).not.toBeInTheDocument();
  });
  it("uses the detail creation time when the selected summary timestamp is invalid", async () => {
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue([summary({ createdAt: "invalid-summary-date" })]),
      getTask: vi.fn().mockResolvedValue({ ...detail("completed"), createdAt: "2026-07-25T09:30:00.000Z" }),
      controlJob: vi.fn(), retryStep: vi.fn(),
    };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: laterTaskCreatedLabel })).toBeInTheDocument();
  });
  it("distinguishes same-minute task controls with task IDs while keeping date-only titles", async () => {
    const rows = [summary(), summary({ id: "job-2", displayName: "另一个旧名称" })];
    const api = { getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus), listTasks: vi.fn().mockResolvedValue(rows), getTask: vi.fn(), controlJob: vi.fn(), retryStep: vi.fn(), deleteTask: vi.fn() };
    render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    await screen.findAllByText(taskCreatedLabel);
    expect(screen.getByRole("checkbox", { name: `选择任务 ${taskCreatedLabel}（job-1）` })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: `选择任务 ${taskCreatedLabel}（job-2）` })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `${taskCreatedLabel}（job-1），运行中` })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `${taskCreatedLabel}（job-2），运行中` })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: `${taskCreatedLabel}（job-1）进度` })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: `${taskCreatedLabel}（job-2）进度` })).toBeInTheDocument();
  });
  it("filters real tasks, keeps terminal tasks visible, and restores selection", async () => {
    const rows = [summary(), summary({ id: "done", displayName: "已完成任务", createdAt: "2026-07-25T09:30:00.000Z", status: "completed", taskType: "image_generation", pending: 0, claimed: 0, failed: 0, succeeded: 4, total: 4 })];
    const api = { getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus), listTasks: vi.fn().mockResolvedValue(rows), getTask: vi.fn().mockResolvedValue(detail("completed")), controlJob: vi.fn(), retryStep: vi.fn() };
    const onSelectTask = vi.fn();
    render(<TaskCenter api={api} initialTaskId="done" onSelectTask={onSelectTask} onViewResults={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: laterTaskCreatedLabel })).toBeInTheDocument();
    expect(api.getTask).toHaveBeenCalledWith("done", expect.any(AbortSignal));
    expect(screen.getByRole("button", { name: new RegExp(laterTaskCreatedLabel) })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("任务类型"), { target: { value: "sofa_pipeline" } });
    expect(screen.queryByRole("button", { name: new RegExp(laterTaskCreatedLabel) })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("任务类型"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("搜索任务"), { target: { value: taskCreatedLabel } });
    expect(screen.getByRole("button", { name: new RegExp(taskCreatedLabel) })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: new RegExp(laterTaskCreatedLabel) })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(taskCreatedLabel) }));
    expect(onSelectTask).toHaveBeenCalledWith("job-1");
  });

  it("changes the real filter options with buttons, wheel, and left-right keys", async () => {
    const rows = [summary(), summary({ id: "done", displayName: "已完成任务", createdAt: "2026-07-25T09:30:00.000Z", status: "completed", taskType: "image_generation" })];
    const api = { getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus), listTasks: vi.fn().mockResolvedValue(rows), getTask: vi.fn().mockResolvedValue(detail()), controlJob: vi.fn(), retryStep: vi.fn() };
    render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    await screen.findByRole("button", { name: new RegExp(taskCreatedLabel) });
    fireEvent.click(screen.getByRole("button", { name: "下一个任务类型" }));
    expect(screen.getByLabelText("任务类型")).toHaveValue("sofa_pipeline");
    expect(screen.queryByRole("button", { name: new RegExp(laterTaskCreatedLabel) })).not.toBeInTheDocument();
    const status = screen.getByLabelText("任务状态");
    fireEvent.wheel(status, { deltaY: 120 });
    expect(status).toHaveValue("queued");
    fireEvent.keyDown(status, { key: "ArrowRight" });
    expect(status).toHaveValue("running");
    expect(screen.getByRole("button", { name: new RegExp(taskCreatedLabel) })).toBeInTheDocument();
  });
  it("renders real succeeded outputs in the image-first gallery without exposing failed activity details", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:task-result");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const liveDetail: TaskDetail = {
      ...detail(),
      steps: [
        { id: "step-front", outputName: "001_01_正面.png", kind: "front", status: "succeeded", error: null, downloadable: true },
        { id: "step-failed", outputName: "001_04_远景.png", kind: "wide", status: "failed", error: "上游连接中断", downloadable: false },
      ],
    };
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue([summary({ total: 2, succeeded: 1, failed: 1, pending: 0, claimed: 0 })]),
      getTask: vi.fn().mockResolvedValue(liveDetail),
      fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
    };

    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    expect(await screen.findByRole("img", { name: "001_01_正面.png" })).toHaveAttribute("src", "blob:task-result");
    expect(api.fetchResult).toHaveBeenCalledWith("job-1", "step-front", expect.any(AbortSignal));
    expect(screen.queryByText(/上游连接中断/)).not.toBeInTheDocument();
  });
  it("cycles successful result images with global arrow keys and keeps the thumbnail selected", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:keyboard-result");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const keyboardDetail: TaskDetail = {
      ...detail("completed"),
      steps: [
        { id: "replace", outputName: "001_00_替换基础图.png", kind: "replace", status: "succeeded", error: null, downloadable: true },
        { id: "failed-front", outputName: "001_01_正面.png", kind: "front", status: "failed", error: "生成失败", downloadable: false },
        { id: "side", outputName: "001_02_侧面.png", kind: "side", status: "succeeded", error: null, downloadable: true },
        { id: "pending-close", outputName: "001_03_近景.png", kind: "close", status: "pending", error: null, downloadable: false },
        { id: "wide", outputName: "001_04_远景.png", kind: "wide", status: "succeeded", error: null, downloadable: true },
      ],
    };
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue([summary({ status: "completed", total: 5, succeeded: 3, failed: 1, pending: 1, claimed: 0 })]),
      getTask: vi.fn().mockResolvedValue(keyboardDetail),
      fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
    };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    const expectSelected = async (name: string) => {
      expect(await screen.findByRole("img", { name })).toBeInTheDocument();
      expect(within(screen.getByLabelText("已完成结果")).getByRole("listitem", { name })).toHaveAttribute("aria-pressed", "true");
    };

    await expectSelected("001_04_远景.png");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await expectSelected("001_00_替换基础图.png");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await expectSelected("001_02_侧面.png");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await expectSelected("001_04_远景.png");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await expectSelected("001_00_替换基础图.png");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await expectSelected("001_04_远景.png");
    const selectedBeforeCapturedKey = screen.getByRole("img").getAttribute("alt");
    const stopArrowPropagation = (event: KeyboardEvent) => event.stopPropagation();
    document.body.addEventListener("keydown", stopArrowPropagation);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    document.body.removeEventListener("keydown", stopArrowPropagation);
    await waitFor(() => expect(screen.getByRole("img")).not.toHaveAttribute("alt", selectedBeforeCapturedKey));
    fireEvent.keyDown(document, { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByLabelText("搜索任务"), { key: "ArrowLeft" });
    await expectSelected("001_04_远景.png");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    await expectSelected("001_02_侧面.png");
  });
  it("selects all 146 successful images with throttled thumbnail wheel controls", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:production-scale");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const steps: TaskDetail["steps"] = Array.from({ length: 150 }, (_, index) => ({
      id: `step-${index}`,
      outputName: `result-${index}.png`,
      kind: index % 4 === 0 ? "replace" : index % 4 === 1 ? "side" : index % 4 === 2 ? "close" : "wide",
      status: index < 146 ? "succeeded" : "failed",
      error: index < 146 ? null : "生成失败",
      downloadable: index < 146,
    }));
    const productionDetail: TaskDetail = { ...detail("completed"), steps };
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue([summary({ status: "completed", total: 150, succeeded: 146, failed: 4, pending: 0, claimed: 0 })]),
      getTask: vi.fn().mockResolvedValue(productionDetail),
      fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
    };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    const strip = await screen.findByRole("list", { name: "已完成结果" });
    expect(within(strip).getAllByRole("listitem")).toHaveLength(146);
    expect(screen.getByText("146 / 146")).toBeInTheDocument();

    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    fireEvent.wheel(strip, { deltaX: -120 });
    expect(await screen.findByRole("img", { name: "result-144.png" })).toBeInTheDocument();
    now.mockReturnValue(1_649);
    fireEvent.wheel(strip, { deltaX: -120 });
    expect(screen.getByRole("img", { name: "result-144.png" })).toBeInTheDocument();
    now.mockReturnValue(1_650);
    fireEvent.wheel(strip, { deltaX: -120 });
    expect(await screen.findByRole("img", { name: "result-143.png" })).toBeInTheDocument();
    fireEvent.click(within(strip).getByRole("button", { name: "result-99.png" }));
    expect(await screen.findByRole("img", { name: "result-99.png" })).toBeInTheDocument();
    expect(screen.getByText("100 / 146")).toBeInTheDocument();
  });
  it("loads the complete 355-item task window", async () => {
    const api = { getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus), listTasks: vi.fn().mockResolvedValue([]), getTask: vi.fn(), controlJob: vi.fn(), retryStep: vi.fn() };
    render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    await waitFor(() => expect(api.listTasks).toHaveBeenCalledWith({ status: "all", type: "all", limit: 500 }, expect.any(AbortSignal)));
  });
  it("polls every ten seconds without overlap, pauses while hidden, resumes immediately, and aborts on unmount", async () => {
    vi.useFakeTimers();
    const first = deferred<TaskSummary[]>();
    const visible = deferred<TaskSummary[]>();
    const api = { getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus), listTasks: vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce([]).mockReturnValueOnce(visible.promise), getTask: vi.fn(), controlJob: vi.fn(), retryStep: vi.fn() };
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

  it.each([
    ["queued", "暂停", "pause"], ["paused", "继续", "resume"], ["running", "停止", "stop"],
  ] as const)("keeps the %s task control at the top without restoring activity details", async (status, label, action) => {
    const row = summary({ status });
    const api = { getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus), listTasks: vi.fn().mockResolvedValue([row]), getTask: vi.fn().mockResolvedValue(detail(status)), controlJob: vi.fn().mockResolvedValue({ status }), retryStep: vi.fn() };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    const controls = await screen.findByRole("group", { name: "任务控制" });
    fireEvent.click(within(controls).getByRole("button", { name: label }));
    await waitFor(() => expect(api.controlJob).toHaveBeenCalledWith("job-1", action));
    expect(screen.queryByRole("region", { name: "处理步骤" })).not.toBeInTheDocument();
    cleanup();
  });

  it("serializes top task controls and reports action errors", async () => {
    const pause = deferred<unknown>();
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue([summary()]), getTask: vi.fn().mockResolvedValue(detail()),
      controlJob: vi.fn().mockReturnValueOnce(pause.promise).mockResolvedValue({ status: "running" }), retryStep: vi.fn(),
    };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    const pauseButton = await screen.findByRole("button", { name: "暂停" });
    const stopButton = screen.getByRole("button", { name: "停止" });
    fireEvent.click(pauseButton);
    fireEvent.click(pauseButton);
    fireEvent.click(stopButton);
    expect(api.controlJob).toHaveBeenCalledTimes(1);
    expect(pauseButton).toBeDisabled();
    expect(stopButton).toBeDisabled();

    await act(async () => { pause.reject(new Error("socket closed")); await pause.promise.catch(() => undefined); });
    expect(await screen.findByText("暂停失败，请稍后重试")).toHaveAttribute("aria-live", "polite");
    await waitFor(() => expect(screen.getByRole("button", { name: "停止" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    await waitFor(() => expect(api.controlJob).toHaveBeenNthCalledWith(2, "job-1", "stop"));
  });
  it("aborts stale detail work and renders a newly selected task without waiting for the old promise", async () => {
    const oldDetail = deferred<TaskDetail>();
    const rows = [summary({ id: "job-a", displayName: "任务 A" }), summary({ id: "job-b", displayName: "任务 B", createdAt: "2026-07-25T09:30:00.000Z" })];
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue(rows),
      getTask: vi.fn((id: string, _signal?: AbortSignal) => id === "job-a" ? oldDetail.promise : Promise.resolve({ ...detail(), id: "job-b", displayName: "任务 B" })),
      controlJob: vi.fn(), retryStep: vi.fn(),
    };
    const view = render(<TaskCenter api={api} initialTaskId="job-a" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    await waitFor(() => expect(api.getTask).toHaveBeenCalledWith("job-a", expect.any(AbortSignal)));
    const oldSignal = api.getTask.mock.calls[0][1] as AbortSignal;

    view.rerender(<TaskCenter api={api} initialTaskId="job-b" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    await waitFor(() => expect(api.getTask).toHaveBeenCalledWith("job-b", expect.any(AbortSignal)));
    expect(oldSignal.aborted).toBe(true);
    expect(await screen.findByRole("heading", { name: laterTaskCreatedLabel })).toBeInTheDocument();
    await act(async () => { oldDetail.resolve({ ...detail(), id: "job-a", displayName: "任务 A" }); await oldDetail.promise; });
    expect(screen.getByRole("heading", { name: laterTaskCreatedLabel })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: taskCreatedLabel })).not.toBeInTheDocument();
  });

});


describe("TaskCenter permanent deletion", () => {
  it("removes one selected task only after explicit confirmation", async () => {
    const rows = [summary(), summary({ id: "job-2", displayName: "保留任务", createdAt: "2026-07-25T09:30:00.000Z" })];
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue(rows),
      getTask: vi.fn().mockResolvedValue(detail()),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
      deleteTask: vi.fn().mockResolvedValue({ kind: "deleted", id: "job-1" }),
    };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: taskCreatedLabel })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: `选择任务 ${taskCreatedLabel}（job-1）` }));
    fireEvent.click(screen.getByRole("button", { name: "删除所选（1）" }));
    expect(api.deleteTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(api.deleteTask).toHaveBeenCalledWith("job-1"));
    expect(screen.queryByRole("button", { name: new RegExp(taskCreatedLabel) })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: new RegExp(laterTaskCreatedLabel) })).toBeInTheDocument();
  });

  it("bulk deletes with at most two active requests", async () => {
    const rows = [
      summary({ id: "job-1", displayName: "任务一" }),
      summary({ id: "job-2", displayName: "任务二", createdAt: "2026-07-25T09:30:00.000Z" }),
      summary({ id: "job-3", displayName: "任务三", createdAt: "2026-07-26T09:30:00.000Z" }),
    ];
    const gates = new Map(rows.map((row) => [row.id, deferred<{ kind: "deleted"; id: string }>()]));
    let active = 0;
    let peak = 0;
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue(rows),
      getTask: vi.fn(),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
      deleteTask: vi.fn((id: string) => {
        active += 1;
        peak = Math.max(peak, active);
        return gates.get(id)!.promise.finally(() => { active -= 1; });
      }),
    };
    render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    await screen.findByRole("button", { name: new RegExp(taskCreatedLabel) });
    for (const row of rows) fireEvent.click(screen.getByRole("checkbox", { name: `选择任务 ${formatTaskCreatedAt(row.createdAt)}（${row.id}）` }));
    fireEvent.click(screen.getByRole("button", { name: "删除所选（3）" }));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(api.deleteTask).toHaveBeenCalledTimes(2));
    expect(peak).toBe(2);
    gates.get("job-1")!.resolve({ kind: "deleted", id: "job-1" });
    await waitFor(() => expect(api.deleteTask).toHaveBeenCalledTimes(3));
    gates.get("job-2")!.resolve({ kind: "deleted", id: "job-2" });
    gates.get("job-3")!.resolve({ kind: "deleted", id: "job-3" });
    await waitFor(() => expect(screen.getByText("暂无任务")).toBeInTheDocument());
    expect(peak).toBe(2);
  });

  it("keeps failed deletions visible and reports the cleanup failure", async () => {
    const api = {
      getBridgeStatus: vi.fn().mockResolvedValue(defaultBridgeStatus),
      listTasks: vi.fn().mockResolvedValue([summary()]),
      getTask: vi.fn().mockResolvedValue(detail()),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
      deleteTask: vi.fn().mockRejectedValue(new Error("asset cleanup failed")),
    };
    render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    await screen.findByRole("heading", { name: taskCreatedLabel });
    fireEvent.click(screen.getByRole("checkbox", { name: `选择任务 ${taskCreatedLabel}（job-1）` }));
    fireEvent.click(screen.getByRole("button", { name: "删除所选（1）" }));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("1 个任务删除失败");
    expect(screen.getByRole("button", { name: new RegExp(taskCreatedLabel) })).toBeInTheDocument();
  });
});
describe("TaskCenter bridge performance integration", () => {
  const liveBridge: BridgeStatus = {
    online: true,
    lastHeartbeat: "2026-07-27T02:00:00.000Z",
    models: ["gpt-image-2"],
    mode: "dual",
    maxWorkers: 2,
    activeWorkers: 2,
    degradedUntil: null,
    degradeReason: null,
    authBlocked: false,
  };

  it("fetches bridge status with the task signal and renders compact active rows plus full selected detail", async () => {
    const rows = [
      summary({ id: "active", displayName: "Active task", status: "running" }),
      summary({ id: "done", displayName: "Completed task", createdAt: "2026-07-25T09:30:00.000Z", status: "completed", pending: 0, claimed: 0 }),
    ];
    const api = {
      listTasks: vi.fn().mockResolvedValue(rows),
      getBridgeStatus: vi.fn().mockResolvedValue(liveBridge),
      getTask: vi.fn().mockResolvedValue({ ...detail(), id: "active", displayName: "Active task" }),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
    };

    render(<TaskCenter api={api} initialTaskId="active" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);

    await waitFor(() => expect(api.getBridgeStatus).toHaveBeenCalledWith(expect.any(AbortSignal)));
    expect(api.listTasks.mock.calls[0][1]).toBe(api.getBridgeStatus.mock.calls[0][0]);
    const activeRow = await screen.findByRole("button", { name: new RegExp(taskCreatedLabel) });
    const completedRow = screen.getByRole("button", { name: new RegExp(laterTaskCreatedLabel) });
    expect(within(activeRow).getByText("稳定模式：双通道")).toBeInTheDocument();
    expect(within(completedRow).queryByText("稳定模式：双通道")).not.toBeInTheDocument();

    await screen.findByRole("heading", { name: taskCreatedLabel });
    const detailPanel = document.querySelector(".task-detail-panel")!;
    const fullStatus = detailPanel.querySelector(".bridge-performance:not(.bridge-performance-compact)")!;
    const statistics = detailPanel.querySelector(".detail-stats")!;
    expect(fullStatus).toBeInTheDocument();
    expect(fullStatus.compareDocumentPosition(statistics) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("polls bridge status every ten seconds and preserves the last successful status on refresh failure", async () => {
    vi.useFakeTimers();
    const api = {
      listTasks: vi.fn().mockResolvedValue([summary({ displayName: "Polling task" })]),
      getBridgeStatus: vi.fn().mockResolvedValueOnce(liveBridge).mockRejectedValueOnce(new Error("offline")),
      getTask: vi.fn(),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
    };

    render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    await act(async () => undefined);
    expect(api.getBridgeStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByText("稳定模式：双通道")).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(api.getBridgeStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByText("稳定模式：双通道")).toBeInTheDocument();
  });

  it("does not let a pending bridge response block task loading or the next list refresh", async () => {
    vi.useFakeTimers();
    const pendingBridge = deferred<BridgeStatus>();
    const api = {
      listTasks: vi.fn()
        .mockResolvedValueOnce([summary({ id: "first", displayName: "First task" })])
        .mockResolvedValueOnce([summary({ id: "second", displayName: "Second task", createdAt: "2026-07-25T09:30:00.000Z" })]),
      getBridgeStatus: vi.fn().mockReturnValue(pendingBridge.promise),
      getTask: vi.fn(),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
    };

    render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    await act(async () => undefined);

    expect(screen.getByRole("button", { name: new RegExp(taskCreatedLabel) })).toBeInTheDocument();
    expect(screen.queryByText("正在加载任务…")).not.toBeInTheDocument();
    const firstSignal = api.getBridgeStatus.mock.calls[0][0] as AbortSignal;

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

    expect(api.listTasks).toHaveBeenCalledTimes(2);
    expect(api.getBridgeStatus).toHaveBeenCalledTimes(2);
    expect(firstSignal.aborted).toBe(true);
    expect(screen.getByRole("button", { name: new RegExp(laterTaskCreatedLabel) })).toBeInTheDocument();
  });
  it("aborts bridge polling and ignores a late response after unmount", async () => {
    const pendingBridge = deferred<BridgeStatus>();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const api = {
      listTasks: vi.fn().mockResolvedValue([]),
      getBridgeStatus: vi.fn().mockReturnValue(pendingBridge.promise),
      getTask: vi.fn(),
      controlJob: vi.fn(),
      retryStep: vi.fn(),
    };

    const view = render(<TaskCenter api={api} onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
    await waitFor(() => expect(api.getBridgeStatus).toHaveBeenCalledTimes(1));
    const signal = api.getBridgeStatus.mock.calls[0][0] as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);

    await act(async () => {
      pendingBridge.resolve(liveBridge);
      await pendingBridge.promise;
    });
    expect(consoleError).not.toHaveBeenCalled();
  });
});
