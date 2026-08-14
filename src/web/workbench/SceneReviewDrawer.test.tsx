import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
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

  it("does not let an older autosave response erase newer typing", async () => {
    vi.useFakeTimers();
    let resolveFirst!: (saved: SceneReview) => void;
    const onSaveFinal = vi.fn()
      .mockImplementationOnce(() => new Promise<SceneReview>((resolve) => { resolveFirst = resolve; }))
      .mockImplementation(async (_sceneId: string, finalText: string) => ({ ...review, finalText, source: "manual" as const }));
    function Harness() {
      const [current, setCurrent] = useState(review);
      return <SceneReviewDrawer review={current} onSaveFinal={onSaveFinal} onRegenerate={vi.fn()} onReviewChange={setCurrent} />;
    }
    render(<Harness />);

    const editor = screen.getByLabelText("当前图片的买家秀评价");
    fireEvent.change(editor, { target: { value: "第一版评价" } });
    await vi.advanceTimersByTimeAsync(450);
    expect(onSaveFinal).toHaveBeenCalledWith("scene-1", "第一版评价");

    fireEvent.change(editor, { target: { value: "第二版评价，不能丢。" } });
    await act(async () => {
      resolveFirst({ ...review, finalText: "第一版评价", source: "manual" });
      await Promise.resolve();
    });
    expect(editor).toHaveValue("第二版评价，不能丢。");

    await vi.advanceTimersByTimeAsync(450);
    expect(onSaveFinal).toHaveBeenLastCalledWith("scene-1", "第二版评价，不能丢。");
  });

  it("does not send a newer autosave until the older server write finishes", async () => {
    vi.useFakeTimers();
    let resolveFirst!: (saved: SceneReview) => void;
    const onSaveFinal = vi.fn()
      .mockImplementationOnce(() => new Promise<SceneReview>((resolve) => { resolveFirst = resolve; }))
      .mockImplementation(async (_sceneId: string, finalText: string) => ({ ...review, finalText, source: "manual" as const }));
    render(<SceneReviewDrawer review={review} onSaveFinal={onSaveFinal} onRegenerate={vi.fn()} onReviewChange={vi.fn()} />);
    const editor = screen.getByLabelText("当前图片的买家秀评价");

    fireEvent.change(editor, { target: { value: "写入 A" } });
    await vi.advanceTimersByTimeAsync(450);
    fireEvent.change(editor, { target: { value: "写入 B" } });
    await vi.advanceTimersByTimeAsync(450);
    expect(onSaveFinal).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst({ ...review, finalText: "写入 A", source: "manual" });
      await Promise.resolve();
    });
    expect(onSaveFinal).toHaveBeenLastCalledWith("scene-1", "写入 B");
  });

  it("autosaves the next edit after a previous edit was confirmed", async () => {
    vi.useFakeTimers();
    const onSaveFinal = vi.fn().mockImplementation(async (_sceneId: string, finalText: string) => ({ ...review, finalText, source: "manual" as const }));
    function Harness() {
      const [current, setCurrent] = useState(review);
      return <SceneReviewDrawer review={current} onSaveFinal={onSaveFinal} onRegenerate={vi.fn()} onReviewChange={setCurrent} />;
    }
    render(<Harness />);
    const editor = screen.getByLabelText("当前图片的买家秀评价");

    fireEvent.change(editor, { target: { value: "第一轮已保存" } });
    await vi.advanceTimersByTimeAsync(450);
    expect(onSaveFinal).toHaveBeenLastCalledWith("scene-1", "第一轮已保存");

    fireEvent.change(editor, { target: { value: "第二轮也必须保存" } });
    await vi.advanceTimersByTimeAsync(450);
    expect(onSaveFinal).toHaveBeenLastCalledWith("scene-1", "第二轮也必须保存");
    expect(onSaveFinal).toHaveBeenCalledTimes(2);
  });

  it("orders regenerate between an older save and later typing", async () => {
    vi.useFakeTimers();
    let resolveSave!: (saved: SceneReview) => void;
    let resolveRegenerate!: (saved: SceneReview) => void;
    const onSaveFinal = vi.fn()
      .mockImplementationOnce(() => new Promise<SceneReview>((resolve) => { resolveSave = resolve; }))
      .mockImplementation(async (_sceneId: string, finalText: string) => ({ ...review, finalText, source: "manual" as const }));
    const onRegenerate = vi.fn(() => new Promise<SceneReview>((resolve) => { resolveRegenerate = resolve; }));
    render(<SceneReviewDrawer review={review} onSaveFinal={onSaveFinal} onRegenerate={onRegenerate} onReviewChange={vi.fn()} />);
    const editor = screen.getByLabelText("当前图片的买家秀评价");

    fireEvent.change(editor, { target: { value: "保存中的正文" } });
    await vi.advanceTimersByTimeAsync(450);
    fireEvent.click(screen.getByRole("button", { name: "AI重新生成" }));
    expect(onRegenerate).not.toHaveBeenCalled();

    await act(async () => { resolveSave({ ...review, finalText: "保存中的正文", source: "manual" }); await Promise.resolve(); });
    expect(onRegenerate).toHaveBeenCalledTimes(1);
    fireEvent.change(editor, { target: { value: "生成期间继续输入" } });
    await vi.advanceTimersByTimeAsync(450);
    expect(onSaveFinal).toHaveBeenCalledTimes(1);

    await act(async () => { resolveRegenerate({ ...review, finalText: "AI 正文", source: "ai", automaticSource: "ai" }); await Promise.resolve(); });
    expect(onSaveFinal).toHaveBeenLastCalledWith("scene-1", "生成期间继续输入");
  });

  it("keeps the current review when regeneration fails", async () => {
    const onRegenerate = vi.fn().mockRejectedValue(new Error("offline"));
    render(<SceneReviewDrawer review={review} onSaveFinal={vi.fn()} onRegenerate={onRegenerate} onReviewChange={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "AI重新生成" }));
    expect(await screen.findByText("AI生成失败，已保留当前评价。可稍后重试。")).toBeInTheDocument();
    expect(screen.getByLabelText("当前图片的买家秀评价")).toHaveValue("布料柔软，坐着很舒服。");
  });

  it("shows that AI is looking at the image while generation is pending", async () => {
    let resolveRegenerate!: (saved: SceneReview) => void;
    const onRegenerate = vi.fn(() => new Promise<SceneReview>((resolve) => { resolveRegenerate = resolve; }));
    render(<SceneReviewDrawer review={review} onSaveFinal={vi.fn()} onRegenerate={onRegenerate} onReviewChange={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "AI重新生成" }));
    expect(screen.getByRole("button", { name: "AI正在看图生成…" })).toBeDisabled();
    await act(async () => { await Promise.resolve(); });
    expect(onRegenerate).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRegenerate({ ...review, finalText: "AI 正文", source: "ai", automaticSource: "ai" });
      await Promise.resolve();
    });
  });
});
