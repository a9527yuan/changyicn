import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SceneReviewDrawer } from "./SceneReviewDrawer";
import type { SceneReview } from "./types";

const review: SceneReview = {
  sceneId: "scene-1", position: 1, sourceName: "001.png", groupName: "奶油风客厅",
  templateType: "fabric", finalText: "布料柔软，坐着很舒服。", source: "template",
  automaticText: "布料柔软，坐着很舒服。", automaticSource: "local", promptSnapshot: "保持沙发颜色",
  manualText: "", updatedAt: "2026-08-13T00:00:00.000Z",
};

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("SceneReviewDrawer", () => {
  it("shows one final buyer-review editor and autosaves its complete text", async () => {
    vi.useFakeTimers();
    const onSaveFinal = vi.fn().mockResolvedValue({ ...review, finalText: "颜色很耐看，坐感也舒服。", source: "manual" as const });
    const onReviewChange = vi.fn();
    render(<SceneReviewDrawer review={review} onSaveFinal={onSaveFinal} onRegenerate={vi.fn()} onReviewChange={onReviewChange} />);

    expect(screen.getByRole("complementary", { name: "买家秀评价" })).toHaveTextContent("布艺模板");
    expect(screen.queryByText("任务说明 / 提示词")).not.toBeInTheDocument();
    expect(screen.queryByText("手动补充")).not.toBeInTheDocument();
    const editor = screen.getByLabelText("当前图片的买家秀评价");
    expect(editor).toHaveValue("布料柔软，坐着很舒服。");
    fireEvent.change(editor, { target: { value: "颜色很耐看，坐感也舒服。" } });
    fireEvent.keyDown(editor, { key: "ArrowRight" });
    await vi.advanceTimersByTimeAsync(450);
    expect(onSaveFinal).toHaveBeenCalledWith("scene-1", "颜色很耐看，坐感也舒服。");
    expect(onReviewChange).toHaveBeenCalledWith(expect.objectContaining({ finalText: "颜色很耐看，坐感也舒服。" }));
  });

  it("keeps the current review when regeneration fails", async () => {
    const onRegenerate = vi.fn().mockRejectedValue(new Error("offline"));
    render(<SceneReviewDrawer review={review} onSaveFinal={vi.fn()} onRegenerate={onRegenerate} onReviewChange={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    expect(await screen.findByText("重新生成失败，已保留当前评价。可稍后重试。")).toBeInTheDocument();
    expect(screen.getByLabelText("当前图片的买家秀评价")).toHaveValue("布料柔软，坐着很舒服。");
  });
});
