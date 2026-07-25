import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResultGallery, type SofaResultGroup } from "./ResultGallery";

class IntersectionObserverMock implements IntersectionObserver {
  static instances: IntersectionObserverMock[] = [];

  readonly root: Element | Document | null;
  readonly rootMargin: string;
  readonly scrollMargin = "0px";
  readonly thresholds: readonly number[];
  readonly observe = vi.fn((_target: Element) => undefined);
  readonly unobserve = vi.fn((_target: Element) => undefined);
  readonly disconnect = vi.fn(() => undefined);
  private readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
    this.callback = callback;
    this.root = options.root ?? null;
    this.rootMargin = options.rootMargin ?? "0px";
    const threshold = options.threshold ?? 0;
    this.thresholds = typeof threshold === "number" ? [threshold] : [...threshold];
    IntersectionObserverMock.instances.push(this);
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  emit(target: Element, isIntersecting: boolean) {
    this.callback([{ target, isIntersecting } as IntersectionObserverEntry], this);
  }
}

function installIntersectionObserver() {
  IntersectionObserverMock.instances = [];
  vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);
}

describe("ResultGallery", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const group: SofaResultGroup = {
    sceneName: "客厅-01.png",
    steps: [
      { id: "living-room-replace", kind: "replace", label: "替换基础图", status: "succeeded", downloadUrl: "/00.png" },
      { id: "living-room-front", kind: "front", label: "正面", status: "succeeded", downloadUrl: "/01.png" },
    ],
  };

  it("groups results by original scene with editorial numbering and downloads", () => {
    render(<ResultGallery groups={[group]} keepReplacement />);
    const scene = screen.getByRole("group", { name: "客厅-01.png" });
    expect(within(scene).getByText("00")).toBeInTheDocument();
    expect(within(scene).getByText("01")).toBeInTheDocument();
    expect(within(scene).getAllByRole("link", { name: /下载/ })).toHaveLength(2);
    expect(within(scene).getByRole("button", { name: "整组下载 客厅-01.png" })).toBeInTheDocument();
    expect(screen.getByText(/24小时/)).toBeInTheDocument();
  });

  it("omits step 00 when replacement retention is off", () => {
    render(<ResultGallery groups={[group]} keepReplacement={false} />);
    expect(screen.queryByText("00")).not.toBeInTheDocument();
    expect(screen.getByText("01")).toBeInTheDocument();
  });

  it("disables group download when there are no successful outputs", () => {
    render(<ResultGallery groups={[{ sceneName: "失败场景.png", steps: [
      { id: "failed-front", kind: "front", label: "正面", status: "failed", downloadUrl: "/failed.png" },
    ] }]} keepReplacement />);
    expect(screen.getByRole("button", { name: "整组下载 失败场景.png" })).toBeDisabled();
  });

  it("downloads step 00 only when replacement retention is enabled", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const fiveSteps: SofaResultGroup = { sceneName: "全景.png", steps: [
      { id: "panorama-replace", kind: "replace", label: "替换基础图", status: "succeeded", downloadUrl: "/00.png" },
      { id: "panorama-front", kind: "front", label: "正面", status: "succeeded", downloadUrl: "/01.png" },
      { id: "panorama-left45", kind: "left45", label: "左前45°", status: "succeeded", downloadUrl: "/02.png" },
      { id: "panorama-right45", kind: "right45", label: "右前45°", status: "succeeded", downloadUrl: "/03.png" },
      { id: "panorama-wide", kind: "wide", label: "远景", status: "succeeded", downloadUrl: "/04.png" },
    ] };
    const { rerender } = render(<ResultGallery groups={[fiveSteps]} keepReplacement={false} />);
    fireEvent.click(screen.getByRole("button", { name: "整组下载 全景.png" }));
    expect(click).toHaveBeenCalledTimes(4);

    click.mockClear();
    rerender(<ResultGallery groups={[fiveSteps]} keepReplacement />);
    fireEvent.click(screen.getByRole("button", { name: "整组下载 全景.png" }));
    expect(click).toHaveBeenCalledTimes(5);
    click.mockRestore();
  });

  it("uses a safe PNG filename for bulk downloads", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    render(<ResultGallery groups={[{ sceneName: "客:厅?.v2.jpg", steps: [
      { id: "safe-filename-front", kind: "front", label: "正面", status: "succeeded", downloadUrl: "/01" },
    ] }]} keepReplacement />);
    fireEvent.click(screen.getByRole("button", { name: "整组下载 客:厅?.v2.jpg" }));
    expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe("客_厅_.v2_01_正面.png");
    click.mockRestore();
  });

  it("uses one viewport-ahead observer and requests an idle preview only after intersection", () => {
    installIntersectionObserver();
    const onPreviewVisible = vi.fn();
    const { unmount } = render(<ResultGallery groups={[{ sceneName: "可见性.png", steps: [
      { id: "visibility-front", kind: "front", label: "正面", status: "succeeded", previewState: "idle" },
      { id: "visibility-failed", kind: "left45", label: "左前45°", status: "failed" },
    ] }]} keepReplacement onPreviewVisible={onPreviewVisible} />);

    expect(IntersectionObserverMock.instances).toHaveLength(1);
    const observer = IntersectionObserverMock.instances[0];
    expect(observer.rootMargin).toBe("100% 0px");

    const eligibleCard = screen.getByText("正面").closest("li");
    const failedCard = screen.getByText("左前45°").closest("li");
    expect(eligibleCard).toHaveAttribute("data-step-id", "visibility-front");
    expect(failedCard).not.toHaveAttribute("data-step-id");
    expect(observer.observe).toHaveBeenCalledOnce();
    expect(observer.observe).toHaveBeenCalledWith(eligibleCard);
    expect(screen.getByText("等待进入可见区域")).toBeInTheDocument();

    observer.emit(eligibleCard!, false);
    expect(onPreviewVisible).not.toHaveBeenCalled();
    observer.emit(eligibleCard!, true);
    expect(onPreviewVisible).toHaveBeenCalledOnce();
    expect(onPreviewVisible).toHaveBeenCalledWith("visibility-front");
    expect(observer.unobserve).toHaveBeenCalledOnce();
    expect(observer.unobserve).toHaveBeenCalledWith(eligibleCard);

    unmount();
    expect(observer.disconnect).toHaveBeenCalledOnce();
  });

  it("observes a succeeded preview with an undefined preview state as idle", () => {
    installIntersectionObserver();
    render(<ResultGallery groups={[{ sceneName: "默认空闲.png", steps: [
      { id: "undefined-state-front", kind: "front", label: "正面", status: "succeeded" },
    ] }]} keepReplacement onPreviewVisible={vi.fn()} />);

    expect(IntersectionObserverMock.instances).toHaveLength(1);
    const observer = IntersectionObserverMock.instances[0];
    const eligibleCard = screen.getByText("正面").closest("li");
    expect(eligibleCard).toHaveAttribute("data-step-id", "undefined-state-front");
    expect(observer.observe).toHaveBeenCalledOnce();
    expect(observer.observe).toHaveBeenCalledWith(eligibleCard);
    expect(screen.getByText("等待进入可见区域")).toBeInTheDocument();
  });

  it("does not observe a hidden replacement card", () => {
    installIntersectionObserver();
    const onPreviewVisible = vi.fn();
    render(<ResultGallery groups={[{ sceneName: "隐藏替换图.png", steps: [
      { id: "hidden-replace", kind: "replace", label: "替换基础图", status: "succeeded", previewState: "idle" },
    ] }]} keepReplacement={false} onPreviewVisible={onPreviewVisible} />);

    expect(screen.queryByText("替换基础图")).not.toBeInTheDocument();
    expect(IntersectionObserverMock.instances).toHaveLength(1);
    expect(IntersectionObserverMock.instances[0].observe).not.toHaveBeenCalled();
  });

  it("renders preview errors and retries the failed preview by step id", () => {
    installIntersectionObserver();
    const onRetryPreview = vi.fn();
    render(<ResultGallery groups={[{ sceneName: "预览失败.png", steps: [
      { id: "error-front", kind: "front", label: "正面", status: "succeeded", previewState: "error", previewError: "预览请求超时" },
      { id: "error-left45", kind: "left45", label: "左前45°", status: "succeeded", previewState: "error" },
    ] }]} keepReplacement onPreviewVisible={vi.fn()} onRetryPreview={onRetryPreview} />);

    expect(screen.getByText("预览请求超时")).toBeInTheDocument();
    expect(screen.getByText("预览加载失败")).toBeInTheDocument();
    const customErrorCard = screen.getByText("预览请求超时").closest("li")!;
    expect(customErrorCard).not.toHaveAttribute("data-step-id");
    fireEvent.click(within(customErrorCard).getByRole("button", { name: "重新加载" }));
    expect(onRetryPreview).toHaveBeenCalledOnce();
    expect(onRetryPreview).toHaveBeenCalledWith("error-front");
    expect(IntersectionObserverMock.instances[0].observe).not.toHaveBeenCalled();
  });

  it("renders an expired preview without observing it", () => {
    installIntersectionObserver();
    render(<ResultGallery groups={[{ sceneName: "过期.png", steps: [
      { id: "expired-front", kind: "front", label: "正面", status: "succeeded", previewState: "expired" },
    ] }]} keepReplacement onPreviewVisible={vi.fn()} />);

    expect(screen.getByText("图片已过期")).toBeInTheDocument();
    expect(screen.getByText("正面").closest("li")).not.toHaveAttribute("data-step-id");
    expect(IntersectionObserverMock.instances).toHaveLength(1);
    expect(IntersectionObserverMock.instances[0].observe).not.toHaveBeenCalled();
  });

  it("lazy-loads existing preview URLs without observing their cards", () => {
    installIntersectionObserver();
    render(<ResultGallery groups={[{ sceneName: "客厅.png", steps: [
      { id: "ready-front", kind: "front", label: "正面", status: "succeeded", previewUrl: "/preview.png", previewState: "ready" },
    ] }]} keepReplacement onPreviewVisible={vi.fn()} />);

    const image = screen.getByRole("img", { name: "客厅.png 正面" });
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveAttribute("decoding", "async");
    expect(screen.getByText("正面").closest("li")).not.toHaveAttribute("data-step-id");
    expect(IntersectionObserverMock.instances).toHaveLength(1);
    expect(IntersectionObserverMock.instances[0].observe).not.toHaveBeenCalled();
  });

  it("renders preview loading state without observing it", () => {
    installIntersectionObserver();
    render(<ResultGallery groups={[{ sceneName: "加载预览.png", steps: [
      { id: "loading-front", kind: "front", label: "正面", status: "succeeded", previewState: "loading" },
    ] }]} keepReplacement onPreviewVisible={vi.fn()} />);

    expect(screen.getByText("正在加载预览…")).toBeInTheDocument();
    expect(screen.getByText("正面").closest("li")).not.toHaveAttribute("data-step-id");
    expect(IntersectionObserverMock.instances).toHaveLength(1);
    expect(IntersectionObserverMock.instances[0].observe).not.toHaveBeenCalled();
  });

  it("keeps existing result groups visible while metadata is loading", () => {
    render(<ResultGallery groups={[group]} keepReplacement loading />);
    expect(screen.getByRole("group", { name: "客厅-01.png" })).toBeInTheDocument();
    expect(screen.queryByText("正在读取任务结果…")).not.toBeInTheDocument();
  });

  it("renders the global loading state when there are no result groups", () => {
    render(<ResultGallery groups={[]} keepReplacement loading />);
    expect(screen.getByText("正在读取任务结果…")).toBeInTheDocument();
  });
});
