import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchApi } from "../lib/workbench-api";
import { InfiniteCanvasPage } from "./InfiniteCanvasPage";

describe("InfiniteCanvasPage connection timeout", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("does not report a connection failure after the iframe has loaded", () => {
    vi.useFakeTimers();
    const api = {
      canvasSSOTicket: vi.fn().mockResolvedValue({
        ticket: "one-time-ticket",
        expiresAt: "2026-08-11T12:00:00.000Z",
      }),
    } as unknown as WorkbenchApi;
    render(<InfiniteCanvasPage src="https://canvas.changyicn.com/" api={api} />);
    const frame = document.querySelector("iframe") as HTMLIFrameElement;

    fireEvent.load(frame);
    act(() => vi.advanceTimersByTime(15_000));

    expect(
      screen.queryByText("\u65e0\u9650\u753b\u5e03\u6682\u65f6\u65e0\u6cd5\u8fde\u63a5"),
    ).not.toBeInTheDocument();
  });
});
