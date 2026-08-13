import { describe, expect, it, vi } from "vitest";
import { PreviewQueue } from "./preview-queue";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};

describe("PreviewQueue", () => {
  it("runs at most four previews and starts the next queued item after one settles", async () => {
    const queue = new PreviewQueue(4);
    const work = Array.from({ length: 5 }, () => deferred<Blob>());
    const loaders = work.map((item) => vi.fn(() => item.promise));

    const promises = loaders.map((loader, index) => queue.enqueue(`step-${index}`, loader));

    expect(loaders.map((loader) => loader.mock.calls.length)).toEqual([1, 1, 1, 1, 0]);
    work[0].resolve(new Blob(["first"]));
    await promises[0];
    expect(loaders[4]).toHaveBeenCalledTimes(1);
    work.slice(1).forEach((item) => item.resolve(new Blob(["rest"])));
    await Promise.all(promises);
  });

  it("deduplicates keys while queued, active, ready, or errored", async () => {
    const queue = new PreviewQueue(1);
    const active = deferred<Blob>();
    const activeLoader = vi.fn(() => active.promise);
    const first = queue.enqueue("same", activeLoader);
    const duplicate = queue.enqueue("same", vi.fn());
    expect(duplicate).toBe(first);
    expect(activeLoader).toHaveBeenCalledTimes(1);

    active.resolve(new Blob(["ok"]));
    await first;
    expect(queue.enqueue("same", vi.fn())).toBe(first);

    const failure = new Error("gone");
    const failed = queue.enqueue("failed", vi.fn().mockRejectedValue(failure));
    await expect(failed).rejects.toBe(failure);
    expect(queue.enqueue("failed", vi.fn())).toBe(failed);
  });

  it("aborts active work, rejects queued work, and clears every key", async () => {
    const queue = new PreviewQueue(1);
    let signal: AbortSignal | undefined;
    const active = queue.enqueue("active", (nextSignal) => {
      signal = nextSignal;
      return new Promise<Blob>((_resolve, reject) => {
        nextSignal.addEventListener("abort", () => reject(nextSignal.reason));
      });
    });
    const queuedLoader = vi.fn();
    const queued = queue.enqueue("queued", queuedLoader);

    queue.abortAll();

    expect(signal?.aborted).toBe(true);
    await expect(active).rejects.toMatchObject({ name: "AbortError" });
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(queuedLoader).not.toHaveBeenCalled();
    expect(queue.size).toBe(0);
  });

  it("retries only after an explicit retry call", async () => {
    const queue = new PreviewQueue(4);
    const loader = vi.fn()
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValueOnce(new Blob(["ok"]));

    await expect(queue.enqueue("step", loader)).rejects.toThrow("temporary");
    await expect(queue.enqueue("step", loader)).rejects.toThrow("temporary");
    expect(loader).toHaveBeenCalledTimes(1);

    await expect(queue.retry("step", loader)).resolves.toBeInstanceOf(Blob);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
