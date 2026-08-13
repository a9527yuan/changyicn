import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadEnvironment } from "../lib/stream-download";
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

  it("downloads every successful result in one task zip without losing the API client context", async () => {
    const fetchResult = vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" }));
    const api = {
      fetchResult(jobId: string, stepId: string, signal?: AbortSignal) {
        expect(this).toBe(api);
        return fetchResult(jobId, stepId, signal);
      },
    };
    const saveBlob = vi.fn();
    const downloadEnvironment: DownloadEnvironment = { saveBlob };
    render(<TaskResultGallery
      api={api}
      jobId="job-batch"
      taskName="客厅洗图"
      downloadEnvironment={downloadEnvironment}
      steps={[
        { ...succeeded("front", "001_01_正面.png"), sourceName: "001.png", position: 1 },
        { ...succeeded("wide", "001_04_远景.png"), kind: "wide", sourceName: "001.png", position: 4 },
      ]}
    />);

    fireEvent.click(await screen.findByRole("button", { name: "打包下载 2 张" }));

    await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1));
    expect(saveBlob.mock.calls[0]?.[1]).toBe("客厅洗图-结果.zip");
    expect(fetchResult).toHaveBeenCalledWith("job-batch", "front", undefined);
    expect(fetchResult).toHaveBeenCalledWith("job-batch", "wide", undefined);
    expect(await screen.findByText("2 张结果已打包下载")).toBeInTheDocument();
  });

  it("locks repeated batch clicks and reports download failures", async () => {
    let rejectDownload: (reason?: unknown) => void = () => undefined;
    const api = {
      fetchResult: vi.fn()
        .mockResolvedValueOnce(new Blob(["preview"], { type: "image/png" }))
        .mockImplementationOnce(() => new Promise<Blob>((_resolve, reject) => { rejectDownload = reject; })),
    };
    const saveBlob = vi.fn();
    render(<TaskResultGallery
      api={api}
      jobId="job-failed-download"
      taskName="失败任务"
      downloadEnvironment={{ saveBlob }}
      steps={[succeeded("front", "001_01_正面.png")]}
    />);

    const button = await screen.findByRole("button", { name: "打包下载 1 张" });
    fireEvent.click(button);
    expect(await screen.findByRole("button", { name: "正在打包 1 张…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "正在打包 1 张…" }));
    expect(api.fetchResult).toHaveBeenCalledTimes(2);

    rejectDownload(new Error("network"));
    expect(await screen.findByText("打包下载失败，请稍后重试")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打包下载 1 张" })).toBeEnabled();
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), "失败任务-结果.zip");
  });
});
