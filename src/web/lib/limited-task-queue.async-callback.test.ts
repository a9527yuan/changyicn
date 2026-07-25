import { describe, expect, it, vi } from "vitest";
import { createLimitedTaskQueue } from "./limited-task-queue";

describe("createLimitedTaskQueue async callbacks", () => {
  it("continues after an async onSuccess callback rejects", async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const sentinelRun = vi.fn(async () => undefined);
    const queue = createLimitedTaskQueue(1);

    queue.enqueue({
      key: "rejecting-success-callback",
      run: async () => "success",
      onSuccess: async () => {
        throw new Error("async onSuccess failed");
      },
      onError: vi.fn(),
    });
    queue.enqueue({
      key: "success-sentinel",
      run: sentinelRun,
      onSuccess: finish,
      onError: vi.fn(),
    });

    await finished;
    expect(sentinelRun).toHaveBeenCalledOnce();
  });

  it("continues after an async onError callback rejects", async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const sentinelRun = vi.fn(async () => undefined);
    const queue = createLimitedTaskQueue(1);

    queue.enqueue({
      key: "rejecting-error-callback",
      run: async () => {
        throw new Error("task failed");
      },
      onSuccess: vi.fn(),
      onError: async () => {
        throw new Error("async onError failed");
      },
    });
    queue.enqueue({
      key: "error-sentinel",
      run: sentinelRun,
      onSuccess: finish,
      onError: vi.fn(),
    });

    await finished;
    expect(sentinelRun).toHaveBeenCalledOnce();
  });
});
