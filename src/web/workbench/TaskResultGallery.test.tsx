import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskResultGallery } from "./TaskResultGallery";
import type { TaskStep } from "./types";

const succeeded = (id: string, outputName: string): TaskStep => ({
  id,
  outputName,
  kind: "front",
  status: "succeeded",
  error: null,
  downloadable: true,
});

describe("TaskResultGallery", () => {
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:front");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("loads the selected succeeded output and releases its object URL", async () => {
    const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
    const { unmount } = render(<TaskResultGallery api={api} jobId="job-1" steps={[
      succeeded("front", "001_01_正面.png"),
    ]} />);

    expect(await screen.findByRole("img", { name: "001_01_正面.png" })).toHaveAttribute("src", "blob:front");
    expect(api.fetchResult).toHaveBeenCalledWith("job-1", "front", expect.any(AbortSignal));

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:front");
  });

  it("shows only real successful downloadable outputs", () => {
    const api = { fetchResult: vi.fn() };
    render(<TaskResultGallery api={api} jobId="job-2" steps={[
      { id: "failed", outputName: "失败.png", kind: "front", status: "failed", error: "上游中断", downloadable: false },
      { id: "pending", outputName: "等待.png", kind: "wide", status: "pending", error: null, downloadable: false },
    ]} />);

    expect(screen.getByText("成功结果会在这里自动出现")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "失败.png" })).not.toBeInTheDocument();
    expect(api.fetchResult).not.toHaveBeenCalled();
  });

  it("retries preview loading without creating another generation task", async () => {
    const api = { fetchResult: vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(new Blob(["ok"], { type: "image/png" })) };
    render(<TaskResultGallery api={api} jobId="job-3" steps={[succeeded("wide", "001_04_远景.png")]} />);

    expect(await screen.findByText("预览加载失败")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新加载预览" }));

    await waitFor(() => expect(api.fetchResult).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("img", { name: "001_04_远景.png" })).toBeInTheDocument();
  });
});

describe("TaskResultGallery labels and downloads", () => {
  beforeEach(() => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:result");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows new side and close labels while preserving legacy angle names", async () => {
    const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
    render(<TaskResultGallery api={api} jobId="job-labels" steps={[
      { ...succeeded("side", "001_02_侧面.png"), kind: "side" },
      { ...succeeded("close", "001_03_近景.png"), kind: "close" },
      { ...succeeded("left", "old-left.png"), kind: "left45" },
      { ...succeeded("right", "old-right.png"), kind: "right45" },
    ]} />);

    expect(await screen.findByText("侧面")).toBeInTheDocument();
    expect(screen.getByText("近景")).toBeInTheDocument();
    expect(screen.getByText("左前45度")).toBeInTheDocument();
    expect(screen.getByText("右前45度")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "下载当前图片" })).toHaveAttribute("download", "old-right.png");
  });
});
