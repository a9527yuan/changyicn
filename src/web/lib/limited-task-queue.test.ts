import { describe, expect, it, vi } from "vitest";
import { createLimitedTaskQueue } from "./limited-task-queue";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
};

describe("createLimitedTaskQueue", () => {
  it("runs no more than four tasks at once", async () => {
    const controls = Array.from({ length: 6 }, () => deferred<number>());
    const starts: number[] = [];
    const queue = createLimitedTaskQueue(4);

    controls.forEach((control, index) => queue.enqueue({
      key: `step-${index}`,
      run: () => {
        starts.push(index);
        return control.promise;
      },
      onSuccess: vi.fn(),
      onError: vi.fn(),
    }));

    expect(starts).toEqual([0, 1, 2, 3]);
    controls[0].resolve(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(starts).toEqual([0, 1, 2, 3, 4]);
  });

  it("deduplicates queued and active keys", () => {
    const active = deferred<void>();
    const activeRun = vi.fn(() => active.promise);
    const pendingRun = vi.fn(async () => undefined);
    const queue = createLimitedTaskQueue(1);

    expect(queue.enqueue({ key: "active", run: activeRun, onSuccess: vi.fn(), onError: vi.fn() })).toBe(true);
    expect(queue.enqueue({ key: "pending", run: pendingRun, onSuccess: vi.fn(), onError: vi.fn() })).toBe(true);
    expect(queue.enqueue({ key: "active", run: activeRun, onSuccess: vi.fn(), onError: vi.fn() })).toBe(false);
    expect(queue.enqueue({ key: "pending", run: pendingRun, onSuccess: vi.fn(), onError: vi.fn() })).toBe(false);
    expect(activeRun).toHaveBeenCalledTimes(1);
    expect(pendingRun).not.toHaveBeenCalled();
  });

  it("allows an explicit retry after a failed task settles", async () => {
    const first = deferred<void>();
    const onError = vi.fn();
    const queue = createLimitedTaskQueue(1);

    queue.enqueue({ key: "retry", run: () => first.promise, onSuccess: vi.fn(), onError });
    first.reject(new Error("network"));
    await Promise.resolve();
    await Promise.resolve();

    expect(onError).toHaveBeenCalledOnce();
    expect(queue.enqueue({
      key: "retry",
      run: async () => undefined,
      onSuccess: vi.fn(),
      onError: vi.fn(),
    })).toBe(true);
  });

  it("clears pending work and does not deliver active callbacks after stop", async () => {
    const success = deferred<void>();
    const failure = deferred<void>();
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const pendingRun = vi.fn(async () => undefined);
    const queue = createLimitedTaskQueue(2);

    queue.enqueue({ key: "success", run: () => success.promise, onSuccess, onError: vi.fn() });
    queue.enqueue({ key: "failure", run: () => failure.promise, onSuccess: vi.fn(), onError });
    queue.enqueue({ key: "pending", run: pendingRun, onSuccess: vi.fn(), onError: vi.fn() });
    queue.stop();

    expect(queue.enqueue({
      key: "stopped",
      run: async () => undefined,
      onSuccess: vi.fn(),
      onError: vi.fn(),
    })).toBe(false);

    success.resolve();
    failure.reject(new Error("late failure"));
    await Promise.allSettled([success.promise, failure.promise]);
    await Promise.resolve();
    await Promise.resolve();

    expect(pendingRun).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
