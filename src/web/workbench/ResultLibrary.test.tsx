import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApiError } from "../lib/workbench-api";
import type { ResultSummaryGroup, TaskDetail } from "./types";
import { buildResultJobs, ResultLibrary } from "./ResultLibrary";

class IntersectionObserverMock implements IntersectionObserver {
  static instances: IntersectionObserverMock[] = [];
  readonly root = null;
  readonly rootMargin: string;
  readonly thresholds = [0];
  readonly observe = vi.fn();
  readonly scrollMargin = "0px";
  readonly unobserve = vi.fn();
  readonly disconnect = vi.fn();
  constructor(private readonly callback: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
    this.rootMargin = options.rootMargin ?? "0px";
    IntersectionObserverMock.instances.push(this);
  }
  takeRecords(): IntersectionObserverEntry[] { return []; }
  emit(target: Element) {
    this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
  }
}

const summary = (overrides: Partial<ResultSummaryGroup> = {}): ResultSummaryGroup => ({
  id: "job-1",
  taskType: "sofa_pipeline",
  createdAt: "2026-07-25T01:00:00.000Z",
  expiresAt: "2026-07-26T01:00:00.000Z",
  expired: false,
  status: "completed",
  outputs: [
    { id: "front-2", position: 1, outputName: "server-front.png", status: "succeeded", expiresAt: "2026-07-26T01:00:00.000Z", expired: false, downloadable: true },
    { id: "replace-1", position: 0, outputName: "server-replace.png", status: "succeeded", expiresAt: "2026-07-26T01:00:00.000Z", expired: false, downloadable: true },
    { id: "close-1", position: 0, outputName: "server-close.png", status: "succeeded", expiresAt: "2026-07-26T01:00:00.000Z", expired: false, downloadable: true },
    { id: "wide-1", position: 0, outputName: "server-wide.png", status: "succeeded", expiresAt: "2026-07-26T01:00:00.000Z", expired: false, downloadable: true },
    { id: "front-1", position: 0, outputName: "server-front.png", status: "succeeded", expiresAt: "2026-07-26T01:00:00.000Z", expired: false, downloadable: true },
  ],
  ...overrides,
});

const detail = (overrides: Partial<TaskDetail> = {}): TaskDetail => ({
  id: "job-1",
  displayName: "两场景批次",
  createdAt: "2026-07-25T01:00:00.000Z",
  taskType: "sofa_pipeline",
  status: "completed",
  steps: [
    { id: "front-2", sceneId: "scene-2", position: 1, sourceName: "餐厅.png", outputName: "server-front.png", kind: "front", status: "succeeded", error: null },
    { id: "wide-1", sceneId: "scene-1", position: 0, sourceName: "客厅?.jpg", outputName: "server-wide.png", kind: "wide", status: "succeeded", error: null },
    { id: "close-1", sceneId: "scene-1", position: 0, sourceName: "客厅?.jpg", outputName: "server-close.png", kind: "close", status: "succeeded", error: null },
    { id: "replace-1", sceneId: "scene-1", position: 0, sourceName: "客厅?.jpg", outputName: "server-replace.png", kind: "replace", status: "succeeded", error: null },
    { id: "front-1", sceneId: "scene-1", position: 0, sourceName: "客厅?.jpg", outputName: "server-front.png", kind: "front", status: "succeeded", error: null },
  ],
  ...overrides,
});

describe("result grouping", () => {
  it("groups sofa outputs by scene position, removes close, and fixes angle order and filenames", () => {
    const jobs = buildResultJobs([summary()], [detail()]);

    expect(jobs[0].scenes.map((scene) => scene.sourceName)).toEqual(["客厅?.jpg", "餐厅.png"]);
    expect(jobs[0].scenes[0].outputs.map((output) => output.kind)).toEqual(["replace", "front", "wide"]);
    expect(jobs[0].scenes[0].outputs.map((output) => output.fileName)).toEqual([
      "客厅__00_替换基础图.png",
      "客厅__01_正面.png",
      "客厅__04_远景.png",
    ]);
  });

  it("sorts image outputs by output position and labels them V1 through Vn", () => {
    const imageSummary = summary({
      taskType: "image_generation",
      outputs: [
        { id: "v2", position: 1, outputName: "two.png", status: "succeeded", expiresAt: null, expired: false, downloadable: true },
        { id: "v1", position: 0, outputName: "one.png", status: "succeeded", expiresAt: null, expired: false, downloadable: true },
      ],
    });
    const imageDetail = detail({
      taskType: "image_generation",
      displayName: "旧任务来源图.png",
      steps: [
        { id: "v2", position: 1, sourceName: "two.png", outputName: "two.png", kind: "replace", status: "succeeded", error: null },
        { id: "v1", position: 0, sourceName: "one.png", outputName: "one.png", kind: "replace", status: "succeeded", error: null },
      ],
    });

    expect(buildResultJobs([imageSummary], [imageDetail])[0].scenes[0].outputs.map(({ label, fileName }) => ({ label, fileName }))).toEqual([
      { label: "V1", fileName: "one.png" },
      { label: "V2", fileName: "two.png" },
    ]);
  });
});

describe("ResultLibrary", () => {
  beforeEach(() => {
    IntersectionObserverMock.instances = [];
    vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows real queue progress for library batch downloads", async () => {
    const api = {
      listResults: vi.fn().mockResolvedValue([summary()]),
      getTask: vi.fn().mockResolvedValue(detail()),
      fetchResult: vi.fn(() => new Promise<Blob>(() => undefined)),
    };
    render(<ResultLibrary api={api} selectedJobId="job-1" downloadEnvironment={{ saveBlob: vi.fn() }} />);
    fireEvent.click(await screen.findByRole("button", { name: "批量下载" }));
    expect(await screen.findByText("0 / 4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "暂停下载" })).toBeInTheDocument();
  });
  it("uses one observer, loads only near-viewport previews, and revokes URLs on task switch and unmount", async () => {
    const fetchResult = vi.fn().mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    const api = {
      listResults: vi.fn().mockResolvedValue([summary()]),
      getTask: vi.fn().mockResolvedValue(detail()),
      fetchResult,
    };
    const view = render(<ResultLibrary api={api} selectedJobId="job-1" />);
    const card = await waitFor(() => { const element = document.querySelector('[data-preview-key="job-1:replace-1"]'); expect(element).not.toBeNull(); return element as HTMLElement; });

    expect(IntersectionObserverMock.instances).toHaveLength(1);
    expect(fetchResult).not.toHaveBeenCalled();
    act(() => IntersectionObserverMock.instances[0].emit(card));
    expect(await screen.findByRole("img", { name: "客厅?.jpg 替换基础图" })).toHaveAttribute("src", "blob:preview");
    expect(fetchResult).toHaveBeenCalledWith("job-1", "replace-1", expect.any(AbortSignal));

    view.rerender(<ResultLibrary api={api} selectedJobId="another-job" />);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
    view.unmount();
    expect(IntersectionObserverMock.instances[0].disconnect).toHaveBeenCalled();
  });

  it("keeps 410/error states stable and retries only after the user clicks", async () => {
    const fetchResult = vi.fn()
      .mockRejectedValueOnce(new WorkbenchApiError(410, "RESULT_EXPIRED", "结果已过期"))
      .mockResolvedValueOnce(new Blob(["png"]));
    const api = {
      listResults: vi.fn().mockResolvedValue([summary()]),
      getTask: vi.fn().mockResolvedValue(detail()),
      fetchResult,
    };
    render(<ResultLibrary api={api} selectedJobId="job-1" />);
    const card = await waitFor(() => { const element = document.querySelector('[data-preview-key="job-1:replace-1"]'); expect(element).not.toBeNull(); return element as HTMLElement; });
    act(() => IntersectionObserverMock.instances[0].emit(card));

    const retry = await screen.findByRole("button", { name: "重试预览 客厅__00_替换基础图.png" });
    await act(async () => { await Promise.resolve(); });
    expect(fetchResult).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    expect(await screen.findByRole("img", { name: "客厅?.jpg 替换基础图" })).toBeInTheDocument();
    expect(fetchResult).toHaveBeenCalledTimes(2);
  });

  it("shows real filters, collapsible task/scenes, status, expiry, empty/error and explicit list retry", async () => {
    const listResults = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([summary()])
      .mockResolvedValueOnce([]);
    const api = { listResults, getTask: vi.fn().mockResolvedValue(detail()), fetchResult: vi.fn() };
    render(<ResultLibrary api={api} selectedJobId="job-1" now={() => Date.parse("2026-07-25T12:00:00.000Z")} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    const task = await screen.findByRole("group", { name: "结果任务 job-1" });
    expect(task).toHaveAttribute("open");
    expect(within(task).getByText("已完成")).toBeInTheDocument();
    expect(within(task).getByText(/到期/)).toBeInTheDocument();
    expect(within(task).getAllByRole("group", { name: /场景/ })).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "自由生图" }));
    await waitFor(() => expect(listResults).toHaveBeenLastCalledWith("image", 60, expect.any(AbortSignal)));
    expect(await screen.findByText("暂无结果")).toBeInTheDocument();
  });
});
