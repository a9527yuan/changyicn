import { useEffect, useMemo, useState } from "react";
import type { WorkbenchApi } from "../lib/workbench-api";
import { createDraftStore, type DraftStore } from "./draft-store";
import { WashStudio } from "./WashStudio";
import { PRIMARY_IMAGE_MODEL, resolveImageModelPolicy } from "./image-model-policy";

type UploadApi = WorkbenchApi;

export function UploadWorkspace({
  api,
  onOpenTask,
  batchDraftStore,
}: {
  api: UploadApi;
  onOpenTask: (id: string) => void;
  batchDraftStore?: DraftStore;
}) {
  const [models, setModels] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const batchStore = useMemo(() => batchDraftStore ?? createDraftStore(), [batchDraftStore]);

  useEffect(() => {
    const controller = new AbortController();
    setModels(null);
    setError("");
    void api.listImageModels(controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setModels(next);
      if (!resolveImageModelPolicy(next).ready) {
        setError(`未检测到 ${PRIMARY_IMAGE_MODEL}，请先连接本地 GPT 生图通道`);
      }
    }).catch((reason) => {
      if (controller.signal.aborted) return;
      setModels([]);
      setError(reason instanceof Error ? reason.message : "图片模型读取失败");
    });
    return () => controller.abort();
  }, [api]);

  const policy = models === null ? null : resolveImageModelPolicy(models);

  return <div className="upload-workspace page-stack">
    <header className="upload-workspace-heading">
      <div><p className="eyebrow">UPLOAD</p><h1>上传与创作</h1><p>上传主产品与场景图片，任务确认后统一到“结果”查看进度和下载。</p></div>
      <div className="image-model-policy" aria-label="图片生成通道"><span>生图模型</span><b>GPT Image 2</b><small>固定双通道</small></div>
    </header>

    {error ? <div className="generate-alert" role="alert">{error}</div> : null}
    {models === null ? <p className="generate-notice" role="status">正在读取图片模型…</p> : null}

    {policy?.ready ? <section data-testid="upload-pane-batch">
      <WashStudio api={api} embedded model={PRIMARY_IMAGE_MODEL} draftStore={batchStore} onOpenTask={onOpenTask} />
    </section> : null}
  </div>;
}
