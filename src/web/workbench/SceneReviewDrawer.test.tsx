import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SceneReviewDrawer } from "./SceneReviewDrawer";
import type { SceneReview } from "./types";

const review: SceneReview = {
  sceneId: "scene-1", position: 1, sourceName: "001.png", groupName: "奶油风客厅",
  automaticText: "本地评价正文", automaticSource: "local", promptSnapshot: "保持沙发颜色",
  manualText: "", updatedAt: "2026-08-13T00:00:00.000Z",
};

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("SceneReviewDrawer", () => {
  it("shows the current scene and autosaves manual text without using AI", async () => {
    vi.useFakeTimers();
    const onSaveManual = vi.fn().mockResolvedValue({ ...review, manualText: "颜色很耐看" });
    const onRegenerate = vi.fn();
    const onReviewChange = vi.fn();
    render(<SceneReviewDrawer review={review} onClose={vi.fn()} onSaveManual={onSaveManual} onRegenerate={onRegenerate} onReviewChange={onReviewChange} />);

    expect(screen.getByRole("complementary", { name: "场景评价" })).toHaveTextContent("奶油风客厅");
    expect(screen.getByText("本地评价正文")).toBeInTheDocument();
    expect(onRegenerate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("手动补充"), { target: { value: "颜色很耐看" } });
    fireEvent.keyDown(screen.getByLabelText("手动补充"), { key: "ArrowRight" });
    await vi.advanceTimersByTimeAsync(450);
    expect(onSaveManual).toHaveBeenCalledWith("scene-1", "颜色很耐看");
    expect(onReviewChange).toHaveBeenCalledWith(expect.objectContaining({ manualText: "颜色很耐看" }));
  });

  it("keeps the old review and shows a retryable message when AI regeneration fails", async () => {
    const onRegenerate = vi.fn().mockRejectedValue(new Error("offline"));
    render(<SceneReviewDrawer review={review} onClose={vi.fn()} onSaveManual={vi.fn()} onRegenerate={onRegenerate} onReviewChange={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    expect(await screen.findByText("重新生成失败，已保留原评价。可稍后重试。")).toBeInTheDocument();
    expect(screen.getByText("本地评价正文")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新生成" })).toBeEnabled();
  });
});
