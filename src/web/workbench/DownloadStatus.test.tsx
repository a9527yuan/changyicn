import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DownloadStatus, type DownloadControllerView, type DownloadViewSnapshot } from "./DownloadStatus";

function fakeController(state: DownloadViewSnapshot["state"] = "running", overrides: Partial<DownloadViewSnapshot> = {}): DownloadControllerView {
  let snapshot: DownloadViewSnapshot = { name: "批量下载", total: 100, completed: 42, succeeded: 40, failed: 2, ...overrides, state };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    pause: vi.fn(() => { snapshot = { ...snapshot, state: "paused" }; listeners.forEach((listener) => listener()); }),
    resume: vi.fn(() => { snapshot = { ...snapshot, state: "running" }; listeners.forEach((listener) => listener()); }),
    cancel: vi.fn(),
    retryFailed: vi.fn(),
  };
}

describe("DownloadStatus", () => {
  afterEach(cleanup);

  it("shows progress and exposes pause and cancel while running", () => {
    const controller = fakeController();
    render(<DownloadStatus controller={controller} />);
    expect(screen.getByText("40 / 100")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "42");
    fireEvent.click(screen.getByRole("button", { name: "暂停下载" }));
    expect(controller.pause).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "继续下载" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消下载" }));
    expect(controller.cancel).toHaveBeenCalled();
  });

  it("offers retrying only failed items after completion", () => {
    const controller = fakeController("completed");
    render(<DownloadStatus controller={controller} />);
    fireEvent.click(screen.getByRole("button", { name: "仅重试失败项" }));
    expect(controller.retryFailed).toHaveBeenCalled();
  });

  it("distinguishes save finalization from completed saving", () => {
    const finalizing = fakeController("finalizing", { total: 45, completed: 45, succeeded: 45, failed: 0 });
    const view = render(<DownloadStatus controller={finalizing} />);
    expect(screen.getByText("正在完成保存…")).toBeInTheDocument();
    expect(screen.queryByText(/下载完成/)).not.toBeInTheDocument();

    view.rerender(<DownloadStatus controller={fakeController("completed", { total: 45, completed: 45, succeeded: 45, failed: 0 })} />);
    expect(screen.getByText("下载完成，45 张图片已保存到您选择的文件夹")).toHaveClass("is-success");
  });

  it("reports a save failure without pretending items failed", () => {
    render(<DownloadStatus controller={fakeController("failed", { total: 45, completed: 45, succeeded: 45, failed: 0 })} />);
    expect(screen.getByText("保存未完成，请重新下载")).toBeInTheDocument();
  });});