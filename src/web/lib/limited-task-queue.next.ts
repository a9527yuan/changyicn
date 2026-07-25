export type QueuedTask<T> = {
  key: string;
  run: () => Promise<T>;
  onSuccess: (value: T) => void;
  onError: (error: unknown) => void;
};

export type LimitedTaskQueue = {
  enqueue<T>(task: QueuedTask<T>): boolean;
  stop(): void;
};

export function createLimitedTaskQueue(limit = 4): LimitedTaskQueue {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("Queue limit must be a positive integer");
  }

  let active = 0;
  let stopped = false;
  const keys = new Set<string>();
  const pending: Array<QueuedTask<unknown>> = [];

  const notify = (callback: () => void) => {
    try {
      callback();
    } catch {
      // Queue callbacks are terminal notifications. Consumer failures must not
      // reject queue bookkeeping or prevent later tasks from starting.
    }
  };

  const drain = () => {
    while (!stopped && active < limit && pending.length) {
      const task = pending.shift()!;
      active += 1;
      void Promise.resolve()
        .then(task.run)
        .then(
          (value) => {
            if (!stopped) notify(() => task.onSuccess(value));
          },
          (error) => {
            if (!stopped) notify(() => task.onError(error));
          },
        )
        .finally(() => {
          active -= 1;
          keys.delete(task.key);
          drain();
        });
    }
  };

  return {
    enqueue<T>(task: QueuedTask<T>) {
      if (stopped || keys.has(task.key)) return false;
      keys.add(task.key);
      pending.push(task as QueuedTask<unknown>);
      drain();
      return true;
    },
    stop() {
      stopped = true;
      pending.length = 0;
      keys.clear();
    },
  };
}
