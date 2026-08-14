import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeTaskDetail, TaskCenter } from "./TaskCenter";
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
  templateType: "fabric", finalText: "布料柔软，坐着很舒服。", source: "template",
  automaticText: "布料柔软，坐着很舒服。", automaticSource: "local", promptSnapshot: "保持沙发颜色",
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
    updateSceneReview: vi.fn().mockImplementation(async (_jobId: string, _sceneId: string, finalText: string) => ({ ...sceneReview, finalText, source: "manual" as const })),
    regenerateSceneReview: vi.fn().mockResolvedValue({ ...sceneReview, finalText: "AI 润色后的评价", automaticText: "AI 润色后的评价", source: "ai" as const, automaticSource: "ai" as const }),
  };
  render(<TaskCenter api={api} initialTaskId="job-1" onSelectTask={vi.fn()} onViewResults={vi.fn()} />);
  return api;
}

describe("TaskCenter result selection and buyer reviews", () => {
  it("keeps a newer locally saved review when an older poll arrives", () => {
    const local = {
      ...detail,
      sceneReviews: [{ ...sceneReview, finalText: "new local text", updatedAt: "2026-08-13T00:02:00.000Z" }],
    };
    const stalePoll = {
      ...detail,
      sceneReviews: [{ ...sceneReview, finalText: "old remote text", updatedAt: "2026-08-13T00:01:00.000Z" }],
    };

    expect(mergeTaskDetail(local, stalePoll).sceneReviews?.[0].finalText).toBe("new local text");
  });

  it("starts with nothing checked, uses Space to toggle and Left/Right only to navigate", async () => {
    setup();
    expect(await screen.findByRole("img", { name: "001_04_远景.png" })).toBeInTheDocument();
    expect(screen.getByText("已选 0 张")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载已选 0 张" })).toBeDisabled();

    fireEvent.keyDown(document, { key: " ", code: "Space" });
    expect(screen.getByText("已选 1 张")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "ArrowLeft" });
    expect(await screen.findByRole("img", { name: "001_01_正面.png" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "ArrowUp" });
    expect(screen.getByRole("img", { name: "001_01_正面.png" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: " ", code: "Space" });
    expect(screen.getByText("已选 2 张")).toBeInTheDocument();

    const search = screen.getByLabelText("搜索任务");
    search.focus();
    fireEvent.keyDown(search, { key: "ArrowRight" });
    expect(screen.getByRole("img", { name: "001_01_正面.png" })).toBeInTheDocument();
  });

  it("uses Space to toggle the current result after its thumbnail was clicked", async () => {
    setup();
    await screen.findByRole("img", { name: "001_04_远景.png" });
    const strip = screen.getByRole("list", { name: "已完成结果" });
    const thumbnail = within(strip).getByRole("button", { name: "001_04_远景.png" });

    fireEvent.click(thumbnail);
    thumbnail.focus();
    fireEvent.keyDown(thumbnail, { key: " ", code: "Space" });

    expect(screen.getByText("已选 1 张")).toBeInTheDocument();
  });

  it("offers visible previous and next buttons for the large preview", async () => {
    setup();
    await screen.findByRole("img", { name: "001_04_远景.png" });

    fireEvent.click(screen.getByRole("button", { name: "上一张" }));
    expect(await screen.findByRole("img", { name: "001_01_正面.png" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下一张" }));
    expect(await screen.findByRole("img", { name: "001_04_远景.png" })).toBeInTheDocument();
  });

  it("uses Space on an activity row to toggle the current preview without moving", async () => {
    setup();
    await screen.findByRole("img", { name: "001_04_远景.png" });
    const activity = screen.getByRole("region", { name: "处理步骤" });
    const frontRow = within(activity).getByRole("button", { name: /001_01_正面/ });

    fireEvent.keyDown(frontRow, { key: " ", code: "Space" });

    expect(screen.getByText("已选 1 张")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "001_04_远景.png" })).toBeInTheDocument();
  });

  it("does not steal Space from unrelated action buttons", async () => {
    setup();
    await screen.findByRole("img", { name: "001_04_远景.png" });
    const selectVisible = screen.getByRole("button", { name: "全选当前筛选" });

    selectVisible.focus();
    fireEvent.keyDown(selectVisible, { key: " ", code: "Space" });

    expect(screen.getByText("已选 0 张")).toBeInTheDocument();
  });

  it("supports every angle filter plus select-visible and clear-all controls", async () => {
    setup();
    await screen.findByRole("img", { name: "001_04_远景.png" });
    const filter = screen.getByLabelText("画面类型");
    expect(within(filter).getByRole("option", { name: "左前45度" })).toBeInTheDocument();
    expect(within(filter).getByRole("option", { name: "右前45度" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "全选当前筛选" }));
    expect(screen.getByText("已选 2 张")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "全部不选" }));
    expect(screen.getByText("已选 0 张")).toBeInTheDocument();
  });

  it("keeps the center preview stable while buyer-review editing lives in the right inspector", async () => {
    const api = setup();
    await screen.findByRole("img", { name: "001_04_远景.png" });
    expect(screen.getByRole("tab", { name: "处理明细" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "买家秀评价" }));
    const editor = screen.getByLabelText("当前图片的买家秀评价");
    fireEvent.change(editor, { target: { value: "颜色很耐看，坐感也舒服。" } });
    fireEvent.keyDown(editor, { key: "ArrowLeft" });
    await waitFor(() => expect(api.updateSceneReview).toHaveBeenCalledWith("job-1", "scene-1", "颜色很耐看，坐感也舒服。"));
    expect(screen.getByRole("img", { name: "001_04_远景.png" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    await waitFor(() => expect(api.regenerateSceneReview).toHaveBeenCalledWith("job-1", "scene-1"));
  });

  it("places the detail tabs below the large preview in the same main result pane", async () => {
    setup();
    await screen.findByRole("img", { name: "001_04_远景.png" });
    const gallery = screen.getByRole("region", { name: "实时结果画廊" });
    const inspector = screen.getByRole("complementary", { name: "任务检查区" });

    expect(gallery.parentElement).toBe(inspector.parentElement);
    expect(gallery.parentElement).toHaveClass("task-result-pane");
  });
});
