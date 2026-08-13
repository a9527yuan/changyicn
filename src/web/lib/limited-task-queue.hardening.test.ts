import { describe, expect, it, vi } from "vitest";
import { createLimitedTaskQueue } from "./limited-task-queue";

describe("createLimitedTaskQueue hardening", () => {
  it("delivers synchronous task failures and keeps the queue retryable", async () => {
    const failure = new Error("synchronous failure");
    const onError = vi.fn();
    const nextRun = vi.fn(async () => undefined);
    const queue = createLimitedTaskQueue(1);
    let escaped: unknown;

    try {
      queue.enqueue({
        key: "sync",
        run: () => {
          throw failure;
        },
        onSuccess: vi.fn(),
        onError,
      });
    } catch (error) {
      escaped = error;
    }

    queue.enqueue({
      key: "next",
      run: nextRun,
      onSuccess: vi.fn(),
      onError: vi.fn(),
    });

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const retryAccepted = queue.enqueue({
      key: "sync",
      run: async () => undefined,
      onSuccess: vi.fn(),
      onError: vi.fn(),
    });

    expect(escaped).toBeUndefined();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(failure);
    expect(nextRun).toHaveBeenCalledOnce();
    expect(retryAccepted).toBe(true);
  });

  it("continues after terminal callbacks throw", async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const finalRun = vi.fn(async () => "final");
    const queue = createLimitedTaskQueue(1);

    queue.enqueue({
      key: "success-callback",
      run: async () => "success",
      onSuccess: () => {
        throw new Error("onSuccess failed");
      },
      onError: vi.fn(),
    });
    queue.enqueue({
      key: "error-callback",
      run: async () => {
        throw new Error("task failed");
      },
      onSuccess: vi.fn(),
      onError: () => {
        throw new Error("onError failed");
      },
    });
    queue.enqueue({
      key: "final",
      run: finalRun,
      onSuccess: finish,
      onError: vi.fn(),
    });

    await finished;
    expect(finalRun).toHaveBeenCalledOnce();
  });
});
