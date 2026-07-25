export type PreviewLoader = (signal: AbortSignal) => Promise<Blob>;
export type PreviewQueueState = "queued" | "active" | "ready" | "error";

type Entry = {
  key: string;
  loader: PreviewLoader;
  state: PreviewQueueState;
  promise: Promise<Blob>;
  resolve: (blob: Blob) => void;
  reject: (reason?: unknown) => void;
  controller?: AbortController;
};

function abortError(): DOMException {
  return new DOMException("Preview request aborted", "AbortError");
}

export class PreviewQueue {
  private readonly entries = new Map<string, Entry>();
  private active = 0;

  constructor(private readonly concurrency = 4) {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError("PreviewQueue concurrency must be a positive integer");
    }
  }

  get size(): number {
    return this.entries.size;
  }

  state(key: string): PreviewQueueState | undefined {
    return this.entries.get(key)?.state;
  }

  enqueue(key: string, loader: PreviewLoader): Promise<Blob> {
    const existing = this.entries.get(key);
    if (existing) return existing.promise;

    let resolve!: (blob: Blob) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<Blob>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    const entry: Entry = { key, loader, state: "queued", promise, resolve, reject };
    this.entries.set(key, entry);
    this.drain();
    return promise;
  }

  retry(key: string, loader: PreviewLoader): Promise<Blob> {
    const existing = this.entries.get(key);
    if (existing?.state !== "error") return existing?.promise ?? this.enqueue(key, loader);
    this.entries.delete(key);
    return this.enqueue(key, loader);
  }

  abortAll(): void {
    const reason = abortError();
    for (const entry of this.entries.values()) {
      if (entry.state === "queued") entry.reject(reason);
      if (entry.state === "active") entry.controller?.abort(reason);
    }
    this.entries.clear();
  }

  private drain(): void {
    while (this.active < this.concurrency) {
      const entry = [...this.entries.values()].find((candidate) => candidate.state === "queued");
      if (!entry) return;
      this.start(entry);
    }
  }

  private start(entry: Entry): void {
    entry.state = "active";
    entry.controller = new AbortController();
    this.active += 1;
    const signal = entry.controller.signal;
    const aborted = new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason ?? abortError()), { once: true });
    });

    let loaded: Promise<Blob>;
    try {
      loaded = entry.loader(signal);
    } catch (error) {
      loaded = Promise.reject(error);
    }

    void Promise.race([loaded, aborted])
      .then((blob) => {
        if (this.entries.get(entry.key) !== entry) return;
        entry.state = "ready";
        this.active -= 1;
        this.drain();
        entry.resolve(blob);
      })
      .catch((reason) => {
        if (this.entries.get(entry.key) === entry) entry.state = "error";
        this.active -= 1;
        this.drain();
        entry.reject(reason);
      });
  }
}
