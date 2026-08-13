import { useEffect, useMemo, useRef, useState } from "react";
import { formatSceneReviewTxt } from "../../shared/scene-review";
import { createResultDownloadQueue, type DownloadEnvironment } from "../lib/stream-download";
import { createDownloadController } from "../lib/download-controller";
import { DownloadStatus } from "./DownloadStatus";
import type { SceneReview, TaskStep } from "./types";

type GalleryApi = {
  fetchResult(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob>;
};

type PreviewState =
  | { state: "idle" | "loading" | "error" }
  | { state: "ready"; url: string; alt: string };

const KIND_LABELS: Record<string, string> = {
  replace: "替换基础图",
  front: "正面",
  side: "侧面",
  close: "近景",
  wide: "远景",
  left45: "左前45度",
  right45: "右前45度",
};

export function resultKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

export function TaskResultGallery({ api, jobId, steps, downloadSteps = steps, sceneReviews = [], taskName, downloadEnvironment, selectedResultId, onSelectResult, onNavigateResult, emptyMessage }: {
  api: GalleryApi;
  jobId: string;
  steps: TaskStep[];
  downloadSteps?: TaskStep[];
  sceneReviews?: SceneReview[];
  taskName?: string;
  downloadEnvironment?: DownloadEnvironment;
  selectedResultId?: string;
  onSelectResult?: (id: string) => void;
  onNavigateResult?: (offset: number) => void;
  emptyMessage?: string;
}) {
  const outputs = useMemo(
    () => steps.filter((step) => step.status === "succeeded" && step.downloadable && !step.expired),
    [steps],
  );
  const [localSelectedId, setLocalSelectedId] = useState("");
  const downloadOutputs = useMemo(
    () => downloadSteps.filter((step) => step.status === "succeeded" && step.downloadable && !step.expired),
    [downloadSteps],
  );
  const stripRef = useRef<HTMLDivElement>(null);
  const resultRefs = useRef(new Map<string, HTMLButtonElement>());
  const [preview, setPreview] = useState<PreviewState>({ state: "idle" });
  const [reloadKey, setReloadKey] = useState(0);
  const [downloadState, setDownloadState] = useState<"idle" | "downloading" | "success" | "error">("idle");
  const activeSelectedId = selectedResultId ?? localSelectedId;
  const selected = outputs.find((step) => step.id === activeSelectedId) ?? outputs.at(-1);
  const selectedIndex = selected ? outputs.findIndex((step) => step.id === selected.id) : -1;
  const selectResult = (id: string) => onSelectResult ? onSelectResult(id) : setLocalSelectedId(id);
  const downloadController = useMemo(() => createDownloadController({
    name: `${taskName?.trim() || jobId} 下载`,
    createQueue: (inputs) => createResultDownloadQueue(inputs, (resultJobId, stepId, signal) => api.fetchResult(resultJobId, stepId, signal), downloadEnvironment),
  }), [api, downloadEnvironment, jobId, taskName]);

  const downloadAll = async () => {
    if (downloadState === "downloading" || downloadOutputs.length === 0) return;
    setDownloadState("downloading");
    const groupName = `${taskName?.trim() || jobId}-结果`;
    const reviewByScene = new Map(sceneReviews.map((review) => [review.sceneId, review]));
    const folderFor = (review: SceneReview) => `${String(review.position).padStart(2, "0")}_${review.groupName.trim() || review.sourceName.replace(/\.[^.]+$/, "")}`;
    const imageInputs = downloadOutputs.map((output, index) => {
      const review = output.sceneId ? reviewByScene.get(output.sceneId) : undefined;
      return {
        id: `${jobId}:${output.id}`,
        groupName,
        jobId,
        stepId: output.id,
        fileName: review ? output.outputName.replace(/^\d+_/, "") : output.outputName,
        order: output.position ?? index,
        downloadable: output.downloadable,
        expired: output.expired,
        itemKind: "image" as const,
        folderPath: review ? [folderFor(review)] : undefined,
      };
    });
    const textInputs = sceneReviews.map((review) => ({
      id: `${jobId}:review:${review.sceneId}`,
      groupName,
      jobId,
      stepId: `review:${review.sceneId}`,
      fileName: "评价.txt",
      order: review.position * 1000 + 999,
      itemKind: "text" as const,
      folderPath: [folderFor(review)],
      textContent: formatSceneReviewTxt(review),
    }));
    await downloadController.start([...imageInputs, ...textInputs]);
    const saved = downloadController.getSnapshot();
    setDownloadState(saved.state === "completed" && saved.failed === 0 ? "success" : "error");
  };

  useEffect(() => {
    if (!selected) {
      setPreview({ state: "idle" });
      return;
    }
    const controller = new AbortController();
    let objectUrl = "";
    setPreview({ state: "loading" });
    void api.fetchResult(jobId, selected.id, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setPreview({ state: "ready", url: objectUrl, alt: selected.outputName });
    }).catch((error) => {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      setPreview({ state: "error" });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, jobId, reloadKey, selected?.id, selected?.outputName]);

  useEffect(() => {
    const strip = stripRef.current;
    const node = selected ? resultRefs.current.get(selected.id) : undefined;
    if (strip && node && typeof strip.scrollTo === "function") {
      const left = Math.max(0, node.offsetLeft - (strip.clientWidth - node.offsetWidth) / 2);
      strip.scrollTo({ left, behavior: "smooth" });
    }
  }, [selected?.id]);

  return <section className="task-result-gallery" aria-label="实时结果画廊">
    <div className={`task-result-stage is-${preview.state}`}>
      {preview.state === "ready" ? <img src={preview.url} alt={preview.alt} /> : null}
      {preview.state === "loading" ? <div className="task-gallery-state" role="status"><i aria-hidden="true" /><b>正在读取最新结果</b><span>图片完成后会自动出现在这里</span></div> : null}
      {preview.state === "error" ? <div className="task-gallery-state"><b>预览加载失败</b><span>只重新读取结果，不会重新生成图片。</span><button type="button" onClick={() => setReloadKey((value) => value + 1)}>重新加载预览</button></div> : null}
      {preview.state === "idle" ? <div className="task-gallery-state"><b>{emptyMessage ?? "成功结果会在这里自动出现"}</b><span>{emptyMessage ? "可调整画面类型或结果状态继续查看。" : "当前任务仍在排队或生成中。"}</span></div> : null}
    </div>
    {downloadOutputs.length > 0 ? <div className="task-result-actions">
      {selectedIndex >= 0 ? <span className="task-result-position" aria-live="polite">{selectedIndex + 1} / {outputs.length}</span> : null}
      {preview.state === "ready" && selected ? <a href={preview.url} download={selected.outputName} aria-label="下载当前图片">下载当前图片</a> : null}
      <button type="button" disabled={downloadState === "downloading"} onClick={() => void downloadAll()}>
        {downloadState === "downloading"
          ? `正在下载 ${downloadOutputs.length} 张…`
          : downloadState === "success"
            ? `再次下载 ${downloadOutputs.length} 张`
            : `打包下载 ${downloadOutputs.length} 张`}
      </button>
    </div> : null}
    <DownloadStatus controller={downloadController} />
    {outputs.length > 0 ? <div ref={stripRef} className="task-result-strip" role="list" aria-label="已完成结果" onWheel={(event) => { const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY; if (!onNavigateResult || Math.abs(delta) < 10) return; event.preventDefault(); onNavigateResult(delta > 0 ? 1 : -1); }}>
      {outputs.map((output) => <button ref={(node) => { if (node) resultRefs.current.set(output.id, node); else resultRefs.current.delete(output.id); }} key={output.id} type="button" role="listitem" aria-label={output.outputName} aria-pressed={output.id === selected?.id} onClick={() => selectResult(output.id)}><span>{resultKindLabel(output.kind)}</span><b>{output.outputName}</b></button>)}
    </div> : null}
  </section>;
}
