import type { DownloadQueueInput, DownloadQueueSnapshot } from "./download-queue";
import type { DownloadControllerView, DownloadViewSnapshot } from "../workbench/DownloadStatus";

type QueueLike = {
  getSnapshot(): DownloadQueueSnapshot;
  subscribe(listener: (snapshot: DownloadQueueSnapshot) => void): () => void;
  start(): Promise<DownloadQueueSnapshot>;
  pause(): void;
  resume(): void;
  cancel(): void;
  retryFailed(): Promise<DownloadQueueSnapshot>;
};

type ControllerOptions = {
  name: string;
  createQueue(inputs: DownloadQueueInput[]): QueueLike;
};

const empty = (name: string): DownloadViewSnapshot => ({ name, state: "idle", total: 0, completed: 0, succeeded: 0, failed: 0 });

export type DownloadController = DownloadControllerView & { start(inputs: DownloadQueueInput[]): Promise<void> };

export function createDownloadController(options: ControllerOptions): DownloadController {
  let snapshot = empty(options.name);
  let queue: QueueLike | null = null;
  let unsubscribe: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const publish = (value: DownloadQueueSnapshot, state: DownloadViewSnapshot["state"] = value.state) => {
    const imageItems = value.items.filter((item) => item.itemKind !== "text");
    const textItems = value.items.filter((item) => item.itemKind === "text");
    snapshot = {
      name: options.name, state, total: value.total, completed: value.completed, succeeded: value.succeeded, failed: value.failed,
      imageTotal: imageItems.length,
      imageSucceeded: imageItems.filter((item) => item.state === "succeeded").length,
      imageFailed: imageItems.filter((item) => item.state === "failed").length,
      textTotal: textItems.length,
      textSucceeded: textItems.filter((item) => item.state === "succeeded").length,
      textFailed: textItems.filter((item) => item.state === "failed").length,
    };
    listeners.forEach((listener) => listener());
  };
  const publishQueue = (value: DownloadQueueSnapshot) => publish(value, value.state === "completed" ? "finalizing" : value.state);
  const run = async (operation: () => Promise<DownloadQueueSnapshot>) => {
    try {
      const value = await operation();
      publish(value, value.state);
    } catch {
      snapshot = { ...snapshot, state: "failed" };
      listeners.forEach((listener) => listener());
    }
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async start(inputs) {
      unsubscribe?.();
      const nextQueue = options.createQueue(inputs);
      queue = nextQueue;
      unsubscribe = nextQueue.subscribe(publishQueue);
      publishQueue(nextQueue.getSnapshot());
      await run(() => nextQueue.start());
    },
    pause() { queue?.pause(); },
    resume() { queue?.resume(); },
    cancel() { queue?.cancel(); },
    async retryFailed() { if (queue) await run(() => queue!.retryFailed()); },
  };
}