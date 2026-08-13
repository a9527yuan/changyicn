export type JobPollStatus = { status: string };

export function startJobPolling(options: {
  request: () => Promise<JobPollStatus>;
  onStatus: (status: JobPollStatus) => void;
  onError?: (error: unknown) => void;
  document?: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
  intervalMs?: number;
}): () => void {
  const doc = options.document;
  const terminal = new Set(["completed", "succeeded", "failed", "stopped"]);
  let stopped = false;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => { if (!stopped && !doc?.hidden) timer = setTimeout(poll, options.intervalMs ?? 2000); };
  const poll = async () => {
    if (stopped || inFlight || doc?.hidden) return;
    inFlight = true;
    try {
      const value = await options.request();
      if (stopped) return;
      options.onStatus(value);
      if (terminal.has(value.status)) { stop(); return; }
    } catch (error) { if (!stopped) options.onError?.(error); }
    finally { inFlight = false; }
    schedule();
  };
  const visibility = () => { if (!doc?.hidden && !stopped && !inFlight) { if (timer) clearTimeout(timer); void poll(); } };
  const stop = () => { stopped = true; if (timer) clearTimeout(timer); doc?.removeEventListener("visibilitychange", visibility); };
  doc?.addEventListener("visibilitychange", visibility);
  if (!doc?.hidden) void poll();
  return stop;
}
