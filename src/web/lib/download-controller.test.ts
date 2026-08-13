import { describe, expect, it, vi } from "vitest";
import { createDownloadController } from "./download-controller";
import type { DownloadQueueSnapshot } from "./download-queue";

const snapshot = (state: DownloadQueueSnapshot["state"], failed = 0): DownloadQueueSnapshot => ({
  state, total: 3, completed: state === "idle" ? 0 : 2, succeeded: failed ? 1 : 2, failed, cancelled: 0, items: [],
});

describe("download controller", () => {
  it("stays finalizing after all items finish until saving resolves", async () => {
    let resolveSave!: (value: DownloadQueueSnapshot) => void;
    let listener!: (value: DownloadQueueSnapshot) => void;
    const completed = snapshot("completed");
    const queue = {
      getSnapshot: vi.fn(() => snapshot("idle")),
      subscribe: vi.fn((next: (value: DownloadQueueSnapshot) => void) => { listener = next; return vi.fn(); }),
      start: vi.fn(() => new Promise<DownloadQueueSnapshot>((resolve) => { resolveSave = resolve; })),
      pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(), retryFailed: vi.fn(),
    };
    const controller = createDownloadController({ name: "任务下载", createQueue: () => queue });

    const saving = controller.start([]);
    listener(completed);
    expect(controller.getSnapshot()).toMatchObject({ state: "finalizing", completed: 2 });
    resolveSave(completed);
    await saving;
    expect(controller.getSnapshot()).toMatchObject({ state: "completed" });
  });

  it("publishes failed and resolves cleanly when final saving rejects", async () => {
    const queue = {
      getSnapshot: () => snapshot("idle"),
      subscribe: vi.fn(() => vi.fn()),
      start: vi.fn().mockRejectedValue(new Error("disk failed")),
      pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(), retryFailed: vi.fn(),
    };
    const controller = createDownloadController({ name: "任务下载", createQueue: () => queue });

    await expect(controller.start([])).resolves.toBeUndefined();
    expect(controller.getSnapshot()).toMatchObject({ state: "failed" });
  });

  it("publishes queue progress and forwards pause resume and cancel", async () => {
    let listener: ((value: DownloadQueueSnapshot) => void) | undefined;
    const queue = {
      getSnapshot: vi.fn(() => snapshot("idle")),
      subscribe: vi.fn((next: (value: DownloadQueueSnapshot) => void) => { listener = next; return vi.fn(); }),
      start: vi.fn().mockResolvedValue(snapshot("completed")),
      pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(), retryFailed: vi.fn(),
    };
    const controller = createDownloadController({ name: "任务下载", createQueue: () => queue });
    const observed: number[] = []; controller.subscribe(() => observed.push(controller.getSnapshot().completed));
    const running = controller.start([]);
    listener?.(snapshot("running"));
    expect(controller.getSnapshot()).toMatchObject({ name: "任务下载", state: "running", completed: 2 });
    controller.pause(); controller.resume(); controller.cancel();
    expect(queue.pause).toHaveBeenCalled(); expect(queue.resume).toHaveBeenCalled(); expect(queue.cancel).toHaveBeenCalled();
    await running; expect(observed.length).toBeGreaterThan(0);
  });

  it("retries only failed queue items", async () => {
    const queue = { getSnapshot: () => snapshot("completed", 1), subscribe: vi.fn(() => vi.fn()), start: vi.fn().mockResolvedValue(snapshot("completed", 1)), pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(), retryFailed: vi.fn().mockResolvedValue(snapshot("completed")) };
    const controller = createDownloadController({ name: "任务下载", createQueue: () => queue });
    await controller.start([]); await controller.retryFailed();
    expect(queue.retryFailed).toHaveBeenCalledTimes(1);
  });
});