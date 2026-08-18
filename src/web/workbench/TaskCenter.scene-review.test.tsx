import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskCenter } from "./TaskCenter";
import type { BridgeStatus } from "./service-status";
import type { SceneReview, TaskDetail, TaskSummary } from "./types";

const bridge: BridgeStatus = {
  online: true, lastHeartbeat: "2026-08-13T00:00:00.000Z", models: ["gpt-image-2"],
  mode: "triple", maxWorkers: 3, activeWorkers: 3, degradedUntil: null, degradeReason: null, authBlocked: false,
};
const task: TaskSummary = {
  id: "job-1", displayName: "客厅批次", taskType: "sofa_pipeline", status: "completed",
  total: 3, succeeded: 2, failed: 1, pending: 0, claimed: 0, averageSeconds: 30,
  claimedOutputNames: [], queuePosition: null, createdAt: "2026-08-13T00:00:00.000Z", updatedAt: "2026-08-13T00:01:00.000Z", expiresAt: null,
};
const sceneReview: SceneReview = {
  sceneId: "scene-1", position: 1, sourceName: "001.png", groupName: "奶油风客厅",
  automaticText: "本地评价正文", automaticSource: "local", promptSnapshot: "保持沙发颜色",
  manualText: "", updatedAt: "2026-08-13T00:00:00.000Z",
};
const detail: TaskDetail = {
  id: "job-1", displayName: "客厅批次", taskType: "sofa_pipeline", status: "completed",
  steps: [
    { id: "front", sceneId: "scene-1", position: 1, sourceName: "001.png", outputName: "001_01_正面.png", kind: "front", status: "succeeded", error: null, downloadable: true },
    { id: "wide", sceneId: "scene-1", position: 4, sourceName: "001.png", outputName: "001_04_远景.png", kind: "wide", status: "succeeded", error: null, downloadable: true },
    { id: "side-failed", sceneId: "scene-2", position: 2, sourceName: "002.png", outputName: "002_02_侧面.png", kind: "side", status: "failed", error: "生成失败", downloadable: false },
  ],
  sceneReviews: [sceneReview, { ...sceneReview, sceneId: "scene-2", position: 2, sourceName: "002.png", groupName: "极简客厅" }],
};

beforeEach(() => {
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:scene-result");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function setup() {
  const api = {
    listTasks: vi.fn().mockResolvedValue([task]), getBridgeStatus: vi.fn().mockResolvedValue(bridge), getTask: vi.fn().mockResolvedValue(detail),
    fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })), controlJob: vi.fn(), retryStep: vi.fn(),
    updateSceneReview: vi.fn().mockImplementation(async (_jobId: string, _sceneId: string, manualText: string) => ({ ...sceneReview, manualText })),
    regenerateSceneReview: vi.fn().mockResolvedValue({ ...sceneReview, automaticText: "AI 润色后的评价", automaticSource: "ai" as const }),
  };
  render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
  return api;
}

describe("TaskCenter scene filtering and review txt", () => {
  it("filters the gallery and activity list and selects the first remaining success", async () => {
    setup();
    expect(await screen.findByRole("img", { name: "001_04_远景.png" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "任务动态" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("画面类型"), { target: { value: "front" } });
    expect(await screen.findByRole("img", { name: "001_01_正面.png" })).toBeInTheDocument();
    expect(within(screen.getByLabelText("已完成结果")).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByText("002_02_侧面.png")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("画面类型"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("结果状态"), { target: { value: "failed" } });
    expect(screen.getByText("002_02_侧面.png")).toBeInTheDocument();
    expect(screen.getByText("筛选结果中没有可预览图片")).toBeInTheDocument();
  });

  it("keeps the drawer closed by default, follows the selected scene, and wires save and regenerate", async () => {
    const api = setup();
    await screen.findByRole("img", { name: "001_04_远景.png" });
    expect(screen.queryByRole("complementary", { name: "买家秀文案" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "买家秀文案" }));
    expect(screen.getByRole("complementary", { name: "买家秀文案" })).toHaveTextContent("奶油风客厅");
    const manual = screen.getByLabelText("手动补充");
    fireEvent.change(manual, { target: { value: "颜色很耐看" } });
    fireEvent.keyDown(manual, { key: "ArrowLeft" });
    await waitFor(() => expect(api.updateSceneReview).toHaveBeenCalledWith("job-1", "scene-1", "颜色很耐看"));
    expect(screen.getByRole("img", { name: "001_04_远景.png" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    await waitFor(() => expect(api.regenerateSceneReview).toHaveBeenCalledWith("job-1", "scene-1"));
    expect(await screen.findByText("AI 润色后的评价")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭买家秀文案" }));
    expect(screen.queryByRole("complementary", { name: "买家秀文案" })).not.toBeInTheDocument();
  });
});

