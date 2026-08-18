import { useSyncExternalStore } from "react";

export type DownloadViewState = "idle" | "waiting-permission" | "running" | "paused" | "finalizing" | "completed" | "failed" | "cancelled";
export type DownloadViewSnapshot = {
  name: string;
  state: DownloadViewState;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  imageTotal?: number;
  imageSucceeded?: number;
  imageFailed?: number;
  textTotal?: number;
  textSucceeded?: number;
  textFailed?: number;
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
  const hasText = (snapshot.textTotal ?? 0) > 0;
  const successText = hasText
    ? `下载完成：${snapshot.imageSucceeded ?? 0} 张图片、${snapshot.textSucceeded ?? 0} 个评价 TXT 已保存到您选择的文件夹`
    : `下载完成，${snapshot.succeeded} 张图片已保存到您选择的文件夹`;
  return <section className="download-status" aria-live="polite">
    <div className="download-status-summary"><b>{snapshot.name}</b><span>{snapshot.succeeded} / {snapshot.total}</span></div>
    <progress max={Math.max(1, snapshot.total)} value={snapshot.completed} />
    {snapshot.state === "finalizing" ? <span role="status">正在完成保存…</span> : null}
    {snapshot.state === "completed" && snapshot.failed === 0 ? <span className="is-success" role="status">{successText}</span> : null}
    {snapshot.state === "failed" ? <span className="is-error" role="alert">保存未完成，请重新下载</span> : null}
    {snapshot.failed > 0 ? <span className="is-error">{hasText ? `图片失败 ${snapshot.imageFailed ?? 0}，TXT 失败 ${snapshot.textFailed ?? 0}` : `${snapshot.failed} 项失败`}</span> : null}
    <div className="download-status-actions">
      {snapshot.state === "running" ? <button type="button" onClick={controller.pause}>暂停下载</button> : null}
      {snapshot.state === "paused" ? <button type="button" onClick={controller.resume}>继续下载</button> : null}
      {snapshot.failed > 0 && snapshot.state === "completed" ? <button type="button" onClick={() => void controller.retryFailed()}>仅重试失败项</button> : null}
      {snapshot.state === "running" || snapshot.state === "paused" ? <button type="button" onClick={controller.cancel}>取消下载</button> : null}
    </div>
  </section>;
}