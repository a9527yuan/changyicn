import { afterEach, describe, expect, it, vi } from "vitest";
import { startJobPolling } from "./job-polling";

describe("startJobPolling", () => {
  afterEach(() => vi.useRealTimers());

  it("polls immediately then every two seconds without overlap and stops at a terminal state", async () => {
    vi.useFakeTimers();
    let release!: (value: { status: string }) => void;
    const request = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { release = resolve; })).mockResolvedValue({ status: "completed" });
    const seen: string[] = [];
    const stop = startJobPolling({ request, onStatus: (value) => seen.push(value.status), document });
    await vi.advanceTimersByTimeAsync(4000);
    expect(request).toHaveBeenCalledTimes(1);
    release({ status: "running" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(seen).toEqual(["running", "completed"]);
    stop();
  });

  it("pauses while hidden, resumes promptly, and cleanup prevents future work", async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValue({ status: "queued" });
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    const stop = startJobPolling({ request, onStatus: vi.fn(), document });
    await vi.advanceTimersByTimeAsync(5000);
    expect(request).not.toHaveBeenCalled();
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
