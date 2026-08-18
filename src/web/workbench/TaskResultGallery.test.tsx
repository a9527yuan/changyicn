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

  it("opens the current image immediately on double-click and closes with Escape", async () => {
    const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
    render(<TaskResultGallery api={api} jobId="job-zoom" steps={[succeeded("front", "front.png")]} />);

    const image = await screen.findByRole("img", { name: "front.png" });
    fireEvent.doubleClick(image);

    expect(screen.getByRole("dialog", { name: "放大查看 front.png" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "放大查看：front.png" })).toHaveAttribute("src", "blob:front");
    expect(api.fetchResult).toHaveBeenCalledTimes(1);
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "放大查看 front.png" })).not.toBeInTheDocument());
    expect(document.body.style.overflow).toBe("");
  });

  it("closes the enlarged image on a second double-click", async () => {
    const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
    render(<TaskResultGallery api={api} jobId="job-zoom-toggle" steps={[succeeded("front", "front.png")]} />);

    const image = await screen.findByRole("img", { name: "front.png" });
    fireEvent.doubleClick(image);
    const enlarged = screen.getByRole("img", { name: "放大查看：front.png" });
    expect(screen.getByRole("dialog", { name: "放大查看 front.png" })).toBeInTheDocument();
    fireEvent.doubleClick(enlarged);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "放大查看 front.png" })).not.toBeInTheDocument());
  });

  it("reuses a viewed result and releases cached object URLs on unmount", async () => {
    let urlIndex = 0;
    const createdUrls: string[] = [];
    vi.mocked(URL.createObjectURL).mockImplementation(() => {
      const url = `blob:cache-${++urlIndex}`;
      createdUrls.push(url);
      return url;
    });
    const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
    const steps = [succeeded("a", "a.png"), succeeded("b", "b.png"), succeeded("c", "c.png")];
    const view = render(<TaskResultGallery api={api} jobId="job-cache" steps={steps} selectedResultId="a" />);

    expect(await screen.findByRole("img", { name: "a.png" })).toBeInTheDocument();
    view.rerender(<TaskResultGallery api={api} jobId="job-cache" steps={steps} selectedResultId="b" />);
    expect(await screen.findByRole("img", { name: "b.png" })).toBeInTheDocument();
    view.rerender(<TaskResultGallery api={api} jobId="job-cache" steps={steps} selectedResultId="a" />);
    expect(await screen.findByRole("img", { name: "a.png" })).toBeInTheDocument();

    expect(api.fetchResult.mock.calls.filter(([, stepId]) => stepId === "a")).toHaveLength(1);
    view.unmount();
    for (const url of createdUrls) expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
  });

  it("keeps only three previews and releases the least recently viewed", async () => {
    let urlIndex = 0;
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:lru-${++urlIndex}`);
    const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
    const steps = [
      succeeded("a", "a.png"),
      succeeded("b", "b.png"),
      succeeded("c", "c.png"),
      succeeded("d", "d.png"),
    ];
    const view = render(<TaskResultGallery api={api} jobId="job-lru" steps={steps} selectedResultId="a" />);

    expect(await screen.findByRole("img", { name: "a.png" })).toBeInTheDocument();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    view.rerender(<TaskResultGallery api={api} jobId="job-lru" steps={steps} selectedResultId="b" />);
    expect(await screen.findByRole("img", { name: "b.png" })).toBeInTheDocument();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    view.rerender(<TaskResultGallery api={api} jobId="job-lru" steps={steps} selectedResultId="c" />);
    expect(await screen.findByRole("img", { name: "c.png" })).toBeInTheDocument();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    view.rerender(<TaskResultGallery api={api} jobId="job-lru" steps={steps} selectedResultId="d" />);
    expect(await screen.findByRole("img", { name: "d.png" })).toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:lru-1");
  });

  it("centers the selected thumbnail inside the horizontal result strip", async () => {
    const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
    const steps = Array.from({ length: 10 }, (_, index) => succeeded(`step-${index}`, `result-${index}.png`));
    const view = render(<TaskResultGallery api={api} jobId="job-scroll" steps={steps} selectedResultId="step-0" />);
    const strip = screen.getByRole("list", { name: "已完成结果" });
    const target = screen.getByRole("listitem", { name: "result-8.png" });
    const scrollTo = vi.fn();
    Object.defineProperties(strip, { clientWidth: { configurable: true, value: 600 }, scrollTo: { configurable: true, value: scrollTo } });
    Object.defineProperties(target, { offsetLeft: { configurable: true, value: 1200 }, offsetWidth: { configurable: true, value: 180 } });

    view.rerender(<TaskResultGallery api={api} jobId="job-scroll" steps={steps} selectedResultId="step-8" />);

    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ left: 990, behavior: "smooth" }));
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
    expect(fetchResult).toHaveBeenCalledWith("job-batch", "front", expect.any(AbortSignal));
    expect(fetchResult).toHaveBeenCalledWith("job-batch", "wide", expect.any(AbortSignal));
    expect(await screen.findByText("下载完成，2 张图片已保存到您选择的文件夹")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再次下载 2 张" })).toBeEnabled();
  });

  it("shows finalizing after every image finishes and success only after saving resolves", async () => {
    let resolveSave!: () => void;
    const saveBlob = vi.fn(() => new Promise<void>((resolve) => { resolveSave = resolve; }));
    const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
    render(<TaskResultGallery api={api} jobId="job-finalizing" taskName="收尾任务" downloadEnvironment={{ saveBlob }} steps={[succeeded("front", "front.png"), succeeded("wide", "wide.png")]} />);

    fireEvent.click(await screen.findByRole("button", { name: "打包下载 2 张" }));

    expect(await screen.findByText("正在完成保存…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "正在下载 2 张…" })).toBeDisabled();
    expect(screen.queryByText(/下载完成/)).not.toBeInTheDocument();
    resolveSave();
    expect(await screen.findByText("下载完成，2 张图片已保存到您选择的文件夹")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再次下载 2 张" })).toBeEnabled();
  });

  it("reports final save failure and unlocks the download button", async () => {
    const api = { fetchResult: vi.fn().mockResolvedValue(new Blob(["image"], { type: "image/png" })) };
    render(<TaskResultGallery api={api} jobId="job-save-failure" taskName="保存失败任务" downloadEnvironment={{ saveBlob: vi.fn().mockRejectedValue(new Error("disk failed")) }} steps={[succeeded("front", "front.png")]} />);

    fireEvent.click(await screen.findByRole("button", { name: "打包下载 1 张" }));

    expect(await screen.findByText("保存未完成，请重新下载")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打包下载 1 张" })).toBeEnabled();
  });
  it("shows queue progress and pauses and resumes the real batch", async () => {
    let release: () => void = () => undefined;
    const api = { fetchResult: vi.fn()
      .mockResolvedValueOnce(new Blob(["preview"]))
      .mockImplementation(() => new Promise<Blob>((resolve) => { release = () => resolve(new Blob(["image"])); })) };
    render(<TaskResultGallery api={api} jobId="job-progress" taskName="进度任务" downloadEnvironment={{ saveBlob: vi.fn() }} steps={[succeeded("front", "front.png"), succeeded("wide", "wide.png")]} />);
    fireEvent.click(await screen.findByRole("button", { name: "打包下载 2 张" }));
    expect(await screen.findByText("0 / 2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "暂停下载" }));
    expect(screen.getByRole("button", { name: "继续下载" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "继续下载" }));
    release();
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
    expect(await screen.findByRole("button", { name: "正在下载 1 张…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "正在下载 1 张…" }));
    expect(api.fetchResult).toHaveBeenCalledTimes(2);

    rejectDownload(new Error("network"));
    expect(await screen.findByText("1 项失败")).toBeInTheDocument();
    expect(screen.queryByText("打包下载失败，请稍后重试")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打包下载 1 张" })).toBeEnabled();
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), "失败任务-结果.zip");
  });
});
