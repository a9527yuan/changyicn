import type { DownloadOutput } from "./stream-download";

export type DownloadQueueInput = DownloadOutput & { id: string; groupName: string };
export type DownloadItemState = "pending" | "downloading" | "waiting" | "succeeded" | "failed" | "cancelled";
export type DownloadQueueState = "idle" | "running" | "paused" | "completed" | "cancelled";
export type DownloadQueueItem = DownloadQueueInput & { attempts: number; state: DownloadItemState; error: unknown | null };
export type DownloadQueueSnapshot = { state: DownloadQueueState; total: number; completed: number; succeeded: number; failed: number; cancelled: number; items: ReadonlyArray<Readonly<DownloadQueueItem>> };
export type DownloadWorker = (item: Readonly<DownloadQueueItem>, signal: AbortSignal) => Promise<void>;

export class DownloadHttpError extends Error {
  readonly status: number;
  constructor(status: number, message = `Download failed with HTTP ${status}`) { super(message); this.name = "DownloadHttpError"; this.status = status; }
}

export function retryableDownloadError(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof DownloadHttpError && (error.status === 429 || error.status >= 500 && error.status <= 599));
}

const DELAYS = [2_000, 5_000, 10_000] as const;
const TERMINAL = new Set<DownloadItemState>(["succeeded", "failed", "cancelled"]);

function wait(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(done, delay);
    signal.addEventListener("abort", abort, { once: true });
    function done() { signal.removeEventListener("abort", abort); resolve(); }
    function abort() { clearTimeout(timer); reject(signal.reason); }
  });
}

export class DownloadQueue {
  private readonly items: DownloadQueueItem[];
  private readonly listeners = new Set<(value: DownloadQueueSnapshot) => void>();
  private readonly resumeWaiters = new Set<() => void>();
  private controller = new AbortController();
  private state: DownloadQueueState = "idle";
  private active = 0;
  private completion: Promise<DownloadQueueSnapshot> | null = null;
  private resolve: ((value: DownloadQueueSnapshot) => void) | null = null;

  constructor(inputs: DownloadQueueInput[], private readonly worker: DownloadWorker) {
    this.items = inputs.map((input) => ({ ...input, attempts: 0, state: "pending", error: null }));
  }

  getSnapshot(): DownloadQueueSnapshot {
    const items = Object.freeze(this.items.map((item) => Object.freeze({ ...item })));
    return Object.freeze({ state: this.state, total: items.length, completed: items.filter((x) => TERMINAL.has(x.state)).length, succeeded: items.filter((x) => x.state === "succeeded").length, failed: items.filter((x) => x.state === "failed").length, cancelled: items.filter((x) => x.state === "cancelled").length, items });
  }

  subscribe(listener: (value: DownloadQueueSnapshot) => void): () => void {
    this.listeners.add(listener);
    try { listener(this.getSnapshot()); }
    catch (error) { this.listeners.delete(listener); throw error; }
    return () => this.listeners.delete(listener);
  }

  start(): Promise<DownloadQueueSnapshot> {
    if (this.completion) return this.completion;
    this.controller = new AbortController(); this.state = "running";
    this.completion = new Promise((resolve) => { this.resolve = resolve; });
    this.publish(); this.launch(); this.finish(); return this.completion;
  }

  pause(): void { if (this.state === "running") { this.state = "paused"; this.publish(); } }
  resume(): void {
    if (this.state !== "paused") return;
    this.state = "running";
    for (const resume of this.resumeWaiters) resume();
    this.resumeWaiters.clear();
    this.publish();
    this.launch();
  }

  cancel(): void {
    if (this.state === "completed" || this.state === "cancelled") return;
    this.state = "cancelled"; this.controller.abort(new DOMException("Download queue cancelled", "AbortError"));
    for (const item of this.items) if (!TERMINAL.has(item.state)) { item.state = "cancelled"; item.error = null; }
    this.publish(); this.finish();
  }

  retryFailed(): Promise<DownloadQueueSnapshot> {
    if (this.state === "running" || this.state === "paused") return this.completion ?? Promise.resolve(this.getSnapshot());
    const failed = this.items.filter((item) => item.state === "failed");
    if (!failed.length) return Promise.resolve(this.getSnapshot());
    for (const item of failed) { item.state = "pending"; item.error = null; }
    this.completion = null; this.resolve = null; return this.start();
  }

  private launch(): void {
    while (this.state === "running" && this.active < 2) {
      const item = this.items.find((x) => x.state === "pending");
      if (!item) break;
      this.active += 1;
      void this.run(item).finally(() => { this.active -= 1; this.launch(); this.finish(); });
    }
  }

  private async run(item: DownloadQueueItem): Promise<void> {
    let retry = 0;
    while (!this.controller.signal.aborted) {
      item.state = "downloading"; item.attempts += 1; this.publish();
      try {
        await this.worker(item, this.controller.signal);
        if (this.controller.signal.aborted) throw this.controller.signal.reason;
        item.state = "succeeded"; item.error = null; this.publish(); return;
      } catch (error) {
        if (this.controller.signal.aborted) { item.state = "cancelled"; item.error = null; this.publish(); return; }
        if (!retryableDownloadError(error) || retry >= DELAYS.length) { item.state = "failed"; item.error = error; this.publish(); return; }
        item.state = "waiting"; item.error = error; this.publish();
        try {
          await wait(DELAYS[retry], this.controller.signal);
          await this.waitUntilResumed(this.controller.signal);
        } catch { item.state = "cancelled"; item.error = null; this.publish(); return; }
        retry += 1;
      }
    }
  }

  private waitUntilResumed(signal: AbortSignal): Promise<void> {
    if (this.state !== "paused") return Promise.resolve();
    return new Promise((resolve, reject) => {
      const resumed = () => { cleanup(); resolve(); };
      const aborted = () => { cleanup(); reject(signal.reason); };
      const cleanup = () => { this.resumeWaiters.delete(resumed); signal.removeEventListener("abort", aborted); };
      this.resumeWaiters.add(resumed);
      signal.addEventListener("abort", aborted, { once: true });
    });
  }
  private finish(): void {
    if (this.active || this.items.some((item) => !TERMINAL.has(item.state))) return;
    if (this.state !== "cancelled") this.state = "completed";
    const resolve = this.resolve; this.resolve = null; this.publish(); resolve?.(this.getSnapshot());
  }

  private publish(): void {
    const value = this.getSnapshot();
    for (const listener of this.listeners) {
      try { listener(value); } catch { /* Subscribers cannot interrupt queue progress. */ }
    }
  }
}

export function createDownloadQueue(inputs: DownloadQueueInput[], worker: DownloadWorker): DownloadQueue { return new DownloadQueue(inputs, worker); }
