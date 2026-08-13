import { useSyncExternalStore } from "react";

export type DownloadViewState = "idle" | "waiting-permission" | "running" | "paused" | "finalizing" | "completed" | "failed" | "cancelled";
export type DownloadViewSnapshot = {
  name: string;
  state: DownloadViewState;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
};

export type DownloadControllerView = {
  getSnapshot(): DownloadViewSnapshot;
  subscribe(listener: () => void): () => void;
  pause(): void;
  resume(): void;
  cancel(): void;
  retryFailed(): void | Promise<unknown>;
};

export function DownloadStatus({ controller }: { controller: DownloadControllerView }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  if (snapshot.state === "idle") return null;
  return <section className="download-status" aria-live="polite">
    <div className="download-status-summary"><b>{snapshot.name}</b><span>{snapshot.succeeded} / {snapshot.total}</span></div>
    <progress max={Math.max(1, snapshot.total)} value={snapshot.completed} />
    {snapshot.failed > 0 ? <span className="is-error">{snapshot.failed} 项失败</span> : null}
    <div className="download-status-actions">
      {snapshot.state === "running" ? <button type="button" onClick={controller.pause}>暂停下载</button> : null}
      {snapshot.state === "paused" ? <button type="button" onClick={controller.resume}>继续下载</button> : null}
      {snapshot.failed > 0 && snapshot.state === "completed" ? <button type="button" onClick={() => void controller.retryFailed()}>仅重试失败项</button> : null}
      {snapshot.state === "running" || snapshot.state === "paused" ? <button type="button" onClick={controller.cancel}>取消下载</button> : null}
    </div>
  </section>;
}