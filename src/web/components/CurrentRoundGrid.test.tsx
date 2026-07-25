import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CurrentRoundGrid } from "./CurrentRoundGrid";

describe("CurrentRoundGrid", () => {
  afterEach(cleanup);

  it("shows clear guidance before a round starts", () => {
    render(<CurrentRoundGrid outputs={[]} expectedCount={0} onRetry={() => undefined} />);
    expect(screen.getByText("从左侧设置开始创作")).toBeInTheDocument();
  });

  it("renders expected skeletons and progress", () => {
    render(<CurrentRoundGrid outputs={[{ id: "1", position: 0, status: "pending" }]} expectedCount={3} onRetry={() => undefined} />);
    expect(screen.getByText("已完成 0/3")).toBeInTheDocument();
    expect(screen.getAllByTestId("output-card")).toHaveLength(3);
  });

  it("shows partial completed output immediately with preview and download", () => {
    render(<CurrentRoundGrid outputs={[{ id: "1", position: 0, status: "succeeded", imageUrl: "blob:one" }, { id: "2", position: 1, status: "claimed" }]} expectedCount={2} onRetry={() => undefined} />);
    expect(screen.getByText("已完成 1/2")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "下载 V1" })).toHaveAttribute("href", "blob:one");
    fireEvent.click(screen.getByRole("button", { name: "预览 V1" }));
    expect(screen.getByRole("dialog", { name: "V1 大图预览" })).toBeInTheDocument();
  });

  it("retries only a failed card", () => {
    const onRetry = vi.fn();
    render(<CurrentRoundGrid outputs={[{ id: "bad", position: 0, status: "failed", error: "上游失败" }]} expectedCount={1} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "重试 V1" }));
    expect(onRetry).toHaveBeenCalledWith("bad");
    expect(screen.getByText("上游失败")).toBeInTheDocument();
  });
});

