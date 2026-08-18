import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchApi } from "../lib/workbench-api";
import * as InfiniteCanvasModule from "./InfiniteCanvasPage";
import { InfiniteCanvasPage } from "./InfiniteCanvasPage";

function createApi() {
  const canvasSSOTicket = vi.fn().mockResolvedValue({
    ticket: "one-time-ticket",
    expiresAt: "2026-08-10T12:00:00.000Z",
  });
  return {
    api: { canvasSSOTicket } as unknown as WorkbenchApi,
    canvasSSOTicket,
  };
}

function dispatchCanvasMessage(frame: HTMLIFrameElement, type: "canvas:sso-ready" | "canvas:sso-required" | "canvas:sso-authenticated") {
  window.dispatchEvent(new MessageEvent("message", {
    data: { type },
    origin: "https://canvas.changyicn.com",
    source: frame.contentWindow,
  }));
}

async function flushAsyncWork() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("InfiniteCanvasPage", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("embeds the configured canvas and clears the loading state", () => {
    const { api } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const frame = screen.getByTitle("无限画布");

    expect(frame).toHaveAttribute("src", "https://canvas.changyicn.com/");
    expect(frame).toHaveAttribute("allow", expect.stringContaining("clipboard-write"));
    expect(screen.getByText("正在连接无限画布…")).toBeInTheDocument();

    fireEvent.load(frame);
    expect(screen.queryByText("正在连接无限画布…")).not.toBeInTheDocument();
  });

  it("offers a reload action when the canvas does not respond", () => {
    vi.useFakeTimers();
    const { api } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);

    act(() => vi.advanceTimersByTime(15_000));

    expect(screen.getByText("无限画布暂时无法连接")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(screen.getByText("正在连接无限画布…")).toBeInTheDocument();
  });

  it("accepts ready messages only from the embedded canvas window at its exact origin", async () => {
    const { api, canvasSSOTicket } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/workbench" api={api} />);
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const target = frame.contentWindow!;
    const postMessage = vi.spyOn(target, "postMessage");

    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        data: { type: "canvas:sso-ready" },
        origin: "https://foreign.example",
        source: target,
      }));
      window.dispatchEvent(new MessageEvent("message", {
        data: { type: "canvas:sso-ready" },
        origin: "https://canvas.changyicn.com",
        source: window,
      }));
      window.dispatchEvent(new MessageEvent("message", {
        data: { type: "canvas:sso-ready" },
        origin: "https://canvas.changyicn.com",
        source: target,
      }));
    });

    await waitFor(() => expect(canvasSSOTicket).toHaveBeenCalledTimes(1));
    expect(postMessage).toHaveBeenCalledWith(
      { type: "canvas:sso-ticket", ticket: "one-time-ticket" },
      "https://canvas.changyicn.com",
    );
  });

  it("shows an auth alert without posting on failure and clears it after a successful retry", async () => {
    const { api, canvasSSOTicket } = createApi();
    canvasSSOTicket
      .mockReset()
      .mockRejectedValueOnce(new Error("ticket unavailable"))
      .mockResolvedValueOnce({ ticket: "retry-ticket", expiresAt: "2026-08-10T12:10:00.000Z" });
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");

    act(() => dispatchCanvasMessage(frame, "canvas:sso-ready"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "\u7ba1\u7406\u5458\u8eab\u4efd\u9a8c\u8bc1\u5931\u8d25\uff0c\u8bf7\u91cd\u65b0\u8fdb\u5165",
    );
    expect(postMessage).not.toHaveBeenCalled();

    act(() => dispatchCanvasMessage(frame, "canvas:sso-required"));
    await waitFor(() => expect(postMessage).toHaveBeenCalledWith(
      { type: "canvas:sso-ticket", ticket: "retry-ticket" },
      "https://canvas.changyicn.com",
    ));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("posts the exact logout message and stops ticket refreshes", async () => {
    vi.useFakeTimers();
    const { api, canvasSSOTicket } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");
    const logoutEvent = (InfiniteCanvasModule as unknown as { CANVAS_LOGOUT_EVENT?: string }).CANVAS_LOGOUT_EVENT;

    expect(logoutEvent).toBe("changyi:canvas-logout");
    act(() => dispatchCanvasMessage(frame, "canvas:sso-ready"));
    await flushAsyncWork();
    act(() => window.dispatchEvent(new Event(logoutEvent!)));

    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "canvas:sso-logout" },
      "https://canvas.changyicn.com",
    );
    act(() => vi.advanceTimersByTime(10 * 60_000));
    await flushAsyncWork();
    expect(canvasSSOTicket).toHaveBeenCalledTimes(1);
  });

  it("keeps the canvas signed out when it requests auth again after logout", async () => {
    vi.useFakeTimers();
    const { api, canvasSSOTicket } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");

    act(() => dispatchCanvasMessage(frame, "canvas:sso-ready"));
    await flushAsyncWork();
    expect(canvasSSOTicket).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(1);

    act(() => window.dispatchEvent(new Event(InfiniteCanvasModule.CANVAS_LOGOUT_EVENT)));
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "canvas:sso-logout" },
      "https://canvas.changyicn.com",
    );

    act(() => {
      dispatchCanvasMessage(frame, "canvas:sso-ready");
      dispatchCanvasMessage(frame, "canvas:sso-required");
    });
    await flushAsyncWork();
    act(() => vi.advanceTimersByTime(10 * 60_000));
    await flushAsyncWork();

    expect(canvasSSOTicket).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "canvas:sso-logout" },
      "https://canvas.changyicn.com",
    );
  });

  it("keeps the canvas signed out when the iframe is reloaded after logout", async () => {
    vi.useFakeTimers();
    const { api, canvasSSOTicket } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");

    act(() => dispatchCanvasMessage(frame, "canvas:sso-ready"));
    await flushAsyncWork();
    expect(canvasSSOTicket).toHaveBeenCalledTimes(1);

    act(() => window.dispatchEvent(new Event(InfiniteCanvasModule.CANVAS_LOGOUT_EVENT)));
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "canvas:sso-logout" },
      "https://canvas.changyicn.com",
    );

    act(() => vi.advanceTimersByTime(15_000));
    fireEvent.click(screen.getByRole("button", { name: "\u91cd\u65b0\u52a0\u8f7d" }));
    const reloadedFrame = document.querySelector("iframe") as HTMLIFrameElement;
    expect(reloadedFrame).not.toBe(frame);
    const reloadedPostMessage = vi.spyOn(reloadedFrame.contentWindow!, "postMessage");

    act(() => {
      dispatchCanvasMessage(reloadedFrame, "canvas:sso-ready");
      dispatchCanvasMessage(reloadedFrame, "canvas:sso-required");
    });
    await flushAsyncWork();
    act(() => vi.advanceTimersByTime(10 * 60_000));
    await flushAsyncWork();

    expect(canvasSSOTicket).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "canvas:sso-logout" },
      "https://canvas.changyicn.com",
    );
    expect(reloadedPostMessage).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent ready requests and maintains one ten-minute refresh interval", async () => {
    vi.useFakeTimers();
    const { api, canvasSSOTicket } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");

    act(() => {
      dispatchCanvasMessage(frame, "canvas:sso-ready");
      dispatchCanvasMessage(frame, "canvas:sso-ready");
    });
    await flushAsyncWork();
    expect(canvasSSOTicket).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(1);
    act(() => dispatchCanvasMessage(frame, "canvas:sso-authenticated"));

    act(() => dispatchCanvasMessage(frame, "canvas:sso-required"));
    await flushAsyncWork();
    expect(canvasSSOTicket).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenCalledTimes(2);
    act(() => dispatchCanvasMessage(frame, "canvas:sso-authenticated"));

    act(() => vi.advanceTimersByTime(10 * 60_000));
    await flushAsyncWork();
    expect(canvasSSOTicket).toHaveBeenCalledTimes(3);
    expect(postMessage).toHaveBeenCalledTimes(3);

    act(() => vi.advanceTimersByTime(10 * 60_000));
    await flushAsyncWork();
    expect(canvasSSOTicket).toHaveBeenCalledTimes(4);
    expect(postMessage).toHaveBeenCalledTimes(4);
  });

  it("does not post a ticket when an in-flight request resolves after unmount", async () => {
    let resolveTicket!: (ticket: { ticket: string; expiresAt: string }) => void;
    const pendingTicket = new Promise<{ ticket: string; expiresAt: string }>((resolve) => {
      resolveTicket = resolve;
    });
    const { api, canvasSSOTicket } = createApi();
    canvasSSOTicket.mockReset().mockReturnValue(pendingTicket);
    const { unmount } = render(
      <InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />,
    );
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const postMessage = vi.spyOn(frame.contentWindow!, "postMessage");

    act(() => dispatchCanvasMessage(frame, "canvas:sso-ready"));
    expect(canvasSSOTicket).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => {
      resolveTicket({ ticket: "late-ticket", expiresAt: "2026-08-10T12:10:00.000Z" });
      await pendingTicket;
    });

    expect(postMessage).not.toHaveBeenCalled();
  });
  it("automatically reloads once when authentication is not acknowledged", async () => {
    vi.useFakeTimers();
    const { api } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const firstFrame = document.querySelector("iframe") as HTMLIFrameElement;
    act(() => dispatchCanvasMessage(firstFrame, "canvas:sso-ready"));
    await flushAsyncWork();
    act(() => vi.advanceTimersByTime(15_000));
    const secondFrame = document.querySelector("iframe") as HTMLIFrameElement;
    expect(secondFrame).not.toBe(firstFrame);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    act(() => dispatchCanvasMessage(secondFrame, "canvas:sso-ready"));
    await flushAsyncWork();
    act(() => vi.advanceTimersByTime(15_000));
    expect(screen.getByRole("alert")).toHaveTextContent("\u7ba1\u7406\u5458\u8eab\u4efd\u9a8c\u8bc1\u8d85\u65f6");
    expect(screen.getByRole("button", { name: "\u91cd\u65b0\u9a8c\u8bc1" })).toBeInTheDocument();
  });

  it("manual authentication retry replaces the iframe and clears the timeout alert", async () => {
    vi.useFakeTimers();
    const { api } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const firstFrame = document.querySelector("iframe") as HTMLIFrameElement;
    act(() => dispatchCanvasMessage(firstFrame, "canvas:sso-ready"));
    await flushAsyncWork();
    act(() => vi.advanceTimersByTime(15_000));
    const secondFrame = document.querySelector("iframe") as HTMLIFrameElement;
    act(() => dispatchCanvasMessage(secondFrame, "canvas:sso-ready"));
    await flushAsyncWork();
    act(() => vi.advanceTimersByTime(15_000));
    fireEvent.click(screen.getByRole("button", { name: "\u91cd\u65b0\u9a8c\u8bc1" }));
    expect(document.querySelector("iframe")).not.toBe(secondFrame);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("authenticated acknowledgement cancels the authentication watchdog", async () => {
    vi.useFakeTimers();
    const { api } = createApi();
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    act(() => dispatchCanvasMessage(frame, "canvas:sso-ready"));
    await flushAsyncWork();
    act(() => dispatchCanvasMessage(frame, "canvas:sso-authenticated"));
    act(() => vi.advanceTimersByTime(30_000));
    expect(document.querySelector("iframe")).toBe(frame);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});