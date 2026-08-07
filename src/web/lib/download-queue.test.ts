import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DownloadHttpError,
  createDownloadQueue,
  retryableDownloadError,
  type DownloadQueueInput,
} from "./download-queue";

function output(id: string, groupName = "瀹㈠巺"): DownloadQueueInput {
  return {
    id,
    groupName,
    jobId: "job-1",
    stepId: id,
    fileName: `${id}.png`,
    order: 0,
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("download queue", () => {
  afterEach(() => vi.useRealTimers());

  it("runs at most two downloads concurrently and continues after one fails", async () => {
    const releases: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const worker = vi.fn(async (item: DownloadQueueInput) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active -= 1;
      if (item.id === "b") throw new DownloadHttpError(404);
    });
    const queue = createDownloadQueue([output("a"), output("b"), output("c")], worker);

    const finished = queue.start();
    await flush();
    expect(worker).toHaveBeenCalledTimes(2);
    releases.splice(0).forEach((release) => release());
    await flush();
    expect(worker).toHaveBeenCalledTimes(3);
    releases.splice(0).forEach((release) => release());
    await finished;

    expect(peak).toBe(2);
    expect(queue.getSnapshot().items.map(({ id, state, attempts }) => ({ id, state, attempts }))).toEqual([
      { id: "a", state: "succeeded", attempts: 1 },
      { id: "b", state: "failed", attempts: 1 },
      { id: "c", state: "succeeded", attempts: 1 },
    ]);
  });

  it("retries network, 429, and 5xx errors after 2s, 5s, and 10s", async () => {
    vi.useFakeTimers();
    const errors = [new TypeError("network"), new DownloadHttpError(429), new DownloadHttpError(503)];
    const worker = vi.fn(async () => {
      const error = errors.shift();
      if (error) throw error;
    });
    const queue = createDownloadQueue([output("retry")], worker);

    const finished = queue.start();
    await flush();
    expect(worker).toHaveBeenCalledTimes(1);
    for (const [index, delay] of [2_000, 5_000, 10_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(worker).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
    }
    await finished;

    expect(worker).toHaveBeenCalledTimes(4);
    expect(queue.getSnapshot().items[0]).toMatchObject({ state: "succeeded", attempts: 4, error: null });
  });

  it("does not start a retry while paused during backoff", async () => {
    vi.useFakeTimers();
    const worker = vi.fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(undefined);
    const queue = createDownloadQueue([output("paused-retry")], worker);

    const finished = queue.start();
    await flush();
    queue.pause();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(worker).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot()).toMatchObject({ state: "paused" });
    queue.resume();
    await finished;
    expect(worker).toHaveBeenCalledTimes(2);
  });
  it("does not retry 404 or 410 and stops retrying after three retries", async () => {
    vi.useFakeTimers();
    for (const status of [404, 410]) {
      const worker = vi.fn().mockRejectedValue(new DownloadHttpError(status));
      const queue = createDownloadQueue([output(String(status))], worker);
      await queue.start();
      expect(worker).toHaveBeenCalledTimes(1);
    }

    const worker = vi.fn().mockRejectedValue(new TypeError("offline"));
    const queue = createDownloadQueue([output("offline")], worker);
    const finished = queue.start();
    await vi.runAllTimersAsync();
    await finished;
    expect(worker).toHaveBeenCalledTimes(4);
    expect(queue.getSnapshot().items[0]).toMatchObject({ state: "failed", attempts: 4 });
  });

  it("pauses new work, resumes it, and publishes immutable progress snapshots", async () => {
    const releases: Array<() => void> = [];
    const snapshots: number[] = [];
    const queue = createDownloadQueue([output("a"), output("b"), output("c")], async () => {
      await new Promise<void>((resolve) => releases.push(resolve));
    });
    const unsubscribe = queue.subscribe((snapshot) => snapshots.push(snapshot.completed));

    const finished = queue.start();
    await flush();
    queue.pause();
    releases.splice(0).forEach((release) => release());
    await flush();
    expect(queue.getSnapshot()).toMatchObject({ state: "paused", completed: 2, total: 3 });
    expect(queue.getSnapshot().items[2].state).toBe("pending");

    queue.resume();
    await flush();
    releases.splice(0).forEach((release) => release());
    await finished;
    unsubscribe();
    expect(queue.getSnapshot()).toMatchObject({ state: "completed", completed: 3, total: 3 });
    expect(snapshots.at(-1)).toBe(3);
  });

  it("cancels both retry waits and active requests through AbortSignal", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const queue = createDownloadQueue([output("wait"), output("request")], async (item, signal) => {
      signals.push(signal);
      if (item.id === "wait") throw new TypeError("offline");
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });

    const finished = queue.start();
    await flush();
    queue.cancel();
    await finished;

    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(queue.getSnapshot()).toMatchObject({ state: "cancelled", completed: 2 });
    expect(queue.getSnapshot().items.every((item) => item.state === "cancelled")).toBe(true);
  });

  it("requeues only failed items with retryFailed", async () => {
    let fail = true;
    const worker = vi.fn(async (item: DownloadQueueInput) => {
      if (item.id === "bad" && fail) throw new DownloadHttpError(404);
    });
    const queue = createDownloadQueue([output("good"), output("bad")], worker);
    await queue.start();
    fail = false;
    await queue.retryFailed();

    expect(worker.mock.calls.map(([item]) => item.id)).toEqual(["good", "bad", "bad"]);
    expect(queue.getSnapshot()).toMatchObject({ state: "completed", succeeded: 2, failed: 0 });
    expect(queue.getSnapshot().items.find((item) => item.id === "bad")).toMatchObject({ attempts: 2, state: "succeeded" });
  });
  it("rolls back a subscriber whose initial callback throws", async () => {
    const throwing = vi.fn(() => { throw new Error("listener failed"); });
    const queue = createDownloadQueue([output("safe")], async () => undefined);

    expect(() => queue.subscribe(throwing)).toThrow("listener failed");
    await expect(queue.start()).resolves.toMatchObject({ state: "completed" });
    expect(throwing).toHaveBeenCalledTimes(1);
  });

  it("isolates later subscriber failures so other listeners and completion continue", async () => {
    const observed: string[] = [];
    const queue = createDownloadQueue([output("safe")], async () => undefined);
    queue.subscribe((snapshot) => {
      if (snapshot.state !== "idle") throw new Error("listener failed");
    });
    queue.subscribe((snapshot) => { observed.push(snapshot.state); });

    await expect(queue.start()).resolves.toMatchObject({ state: "completed" });
    expect(observed).toContain("running");
    expect(observed.at(-1)).toBe("completed");
  });

  it("returns deeply frozen snapshots that do not change with later progress", async () => {
    let release!: () => void;
    const queue = createDownloadQueue([output("frozen")], async () => {
      await new Promise<void>((resolve) => { release = resolve; });
    });
    const old = queue.getSnapshot();

    expect(Object.isFrozen(old)).toBe(true);
    expect(Object.isFrozen(old.items)).toBe(true);
    expect(Object.isFrozen(old.items[0])).toBe(true);
    const finished = queue.start();
    await flush();
    expect(old).toMatchObject({ state: "idle", completed: 0 });
    expect(old.items[0]).toMatchObject({ state: "pending", attempts: 0 });
    release();
    await finished;
    expect(old).toMatchObject({ state: "idle", completed: 0 });
    expect(old.items[0]).toMatchObject({ state: "pending", attempts: 0 });
  });
});

describe("retryableDownloadError", () => {
  it("classifies only transient download failures as retryable", () => {
    expect(retryableDownloadError(new TypeError("network"))).toBe(true);
    expect(retryableDownloadError(new DownloadHttpError(429))).toBe(true);
    expect(retryableDownloadError(new DownloadHttpError(500))).toBe(true);
    expect(retryableDownloadError(new DownloadHttpError(599))).toBe(true);
    expect(retryableDownloadError(new DownloadHttpError(404))).toBe(false);
    expect(retryableDownloadError(new DownloadHttpError(410))).toBe(false);
    expect(retryableDownloadError(new Error("bad data"))).toBe(false);
  });
});
