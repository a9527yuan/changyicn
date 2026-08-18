import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
type ReadyPreview = Extract<PreviewState, { state: "ready" }>;
type LoadingPreview = {
  state: "loading";
  controller: AbortController;
  promise: Promise<ReadyPreview>;
};
type PreviewCacheEntry = ReadyPreview | LoadingPreview;
const PREVIEW_CACHE_LIMIT = 3;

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

function releasePreviewEntry(entry: PreviewCacheEntry) {
  if (entry.state === "loading") entry.controller.abort();
  else URL.revokeObjectURL(entry.url);
}

function trimPreviewCache(cache: Map<string, PreviewCacheEntry>, keepId: string) {
  while (cache.size > PREVIEW_CACHE_LIMIT) {
    const disposable = [...cache.entries()].find(([id]) => id !== keepId);
    if (!disposable) return;
    const [id, entry] = disposable;
    cache.delete(id);
    releasePreviewEntry(entry);
  }
}

export function TaskResultGallery({
  api,
  jobId,
  steps,
  downloadSteps = steps,
  sceneReviews = [],
  taskName,
  downloadEnvironment,
  selectedResultId,
  onSelectResult,
  onNavigateResult,
  selectedDownloadIds,
  onToggleDownload,
  emptyMessage,
}: {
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
  selectedDownloadIds?: ReadonlySet<string>;
  onToggleDownload?: (id: string) => void;
  emptyMessage?: string;
}) {
  const outputs = useMemo(
    () => steps.filter((step) => step.status === "succeeded" && step.downloadable && !step.expired),
    [steps],
  );
  const downloadOutputs = useMemo(
    () => downloadSteps.filter((step) => step.status === "succeeded" && step.downloadable && !step.expired),
    [downloadSteps],
  );
  const controlledSelection = selectedDownloadIds !== undefined;
  const effectiveSelectedIds = useMemo(
    () => selectedDownloadIds ?? new Set(downloadOutputs.map((step) => step.id)),
    [downloadOutputs, selectedDownloadIds],
  );
  const selectedDownloadOutputs = useMemo(
    () => downloadOutputs.filter((step) => effectiveSelectedIds.has(step.id)),
    [downloadOutputs, effectiveSelectedIds],
  );
  const [localSelectedId, setLocalSelectedId] = useState("");
  const stripRef = useRef<HTMLDivElement>(null);
  const resultRefs = useRef(new Map<string, HTMLElement>());
  const previewCacheRef = useRef(new Map<string, PreviewCacheEntry>());
  const [preview, setPreview] = useState<PreviewState>({ state: "idle" });
  const [expanded, setExpanded] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [downloadState, setDownloadState] = useState<"idle" | "downloading" | "success" | "error">("idle");
  const activeSelectedId = selectedResultId ?? localSelectedId;
  const selected = outputs.find((step) => step.id === activeSelectedId) ?? outputs.at(-1);
  const selectedIdRef = useRef(""); selectedIdRef.current = selected?.id ?? "";
  const selectedIndex = selected ? outputs.findIndex((step) => step.id === selected.id) : -1;
  const selectResult = (id: string) => onSelectResult ? onSelectResult(id) : setLocalSelectedId(id);
  const loadPreview = useCallback((step: TaskStep): Promise<ReadyPreview> => {
    const cache = previewCacheRef.current;
    const existing = cache.get(step.id);
    if (existing) {
      cache.delete(step.id);
      cache.set(step.id, existing);
      return existing.state === "ready" ? Promise.resolve(existing) : existing.promise;
    }

    const controller = new AbortController();
    let promise!: Promise<ReadyPreview>;
    promise = api.fetchResult(jobId, step.id, controller.signal).then((blob) => {
      if (controller.signal.aborted) throw new DOMException("Preview request aborted", "AbortError");
      const ready: ReadyPreview = {
        state: "ready",
        url: URL.createObjectURL(blob),
        alt: step.outputName,
      };
      const current = cache.get(step.id);
      if (current?.state !== "loading" || current.promise !== promise) {
        URL.revokeObjectURL(ready.url);
        throw new DOMException("Preview request superseded", "AbortError");
      }
      cache.delete(step.id);
      cache.set(step.id, ready);
      trimPreviewCache(cache, selectedIdRef.current);
      return ready;
    }).catch((error) => {
      const current = cache.get(step.id);
      if (current?.state === "loading" && current.promise === promise) cache.delete(step.id);
      throw error;
    });
    cache.set(step.id, { state: "loading", controller, promise });
    return promise;
  }, [api, jobId]);

  useEffect(() => {
    const cache = previewCacheRef.current;
    return () => {
      for (const entry of cache.values()) releasePreviewEntry(entry);
      cache.clear();
    };
  }, [api, jobId]);

  const downloadController = useMemo(() => createDownloadController({
    name: `${taskName?.trim() || jobId} 下载`,
    createQueue: (inputs) => createResultDownloadQueue(
      inputs,
      (resultJobId, stepId, signal) => api.fetchResult(resultJobId, stepId, signal),
      downloadEnvironment,
    ),
  }), [api, downloadEnvironment, jobId, taskName]);

  const downloadSelected = async () => {
    if (downloadState === "downloading" || selectedDownloadOutputs.length === 0) return;
    setDownloadState("downloading");
    const groupName = `${taskName?.trim() || jobId}-结果`;
    const reviewByScene = new Map(sceneReviews.map((review) => [review.sceneId, review]));
    const selectedSceneIds = new Set(
      selectedDownloadOutputs.flatMap((output) => output.sceneId ? [output.sceneId] : []),
    );
    const folderFor = (review: SceneReview) =>
      `${String(review.position).padStart(2, "0")}_${review.groupName.trim() || review.sourceName.replace(/\.[^.]+$/, "")}`;
    const imageInputs = selectedDownloadOutputs.map((output, index) => {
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
    const reviewsForDownload = controlledSelection
      ? sceneReviews.filter((review) => selectedSceneIds.has(review.sceneId))
      : sceneReviews;
    const textInputs = reviewsForDownload.map((review) => ({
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
      setExpanded(false);
      return;
    }
    const cached = previewCacheRef.current.get(selected.id);
    if (cached?.state === "ready") {
      previewCacheRef.current.delete(selected.id);
      previewCacheRef.current.set(selected.id, cached);
      setPreview(cached);
      return;
    }
    let cancelled = false;
    setPreview({ state: "loading" });
    void loadPreview(selected).then((ready) => {
      if (!cancelled) setPreview(ready);
    }).catch((error) => {
      if (cancelled || (error instanceof DOMException && error.name === "AbortError")) return;
      setExpanded(false);
      setPreview({ state: "error" });
    });
    return () => {
      cancelled = true;
    };
  }, [loadPreview, reloadKey, selected?.id, selected?.outputName]);

  useEffect(() => {
    if (!expanded) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      document.body.style.overflow = previousOverflow;
    };
  }, [expanded]);

  useEffect(() => {
    const strip = stripRef.current;
    const node = selected ? resultRefs.current.get(selected.id) : undefined;
    if (strip && node && typeof strip.scrollTo === "function") {
      const left = Math.max(0, node.offsetLeft - (strip.clientWidth - node.offsetWidth) / 2);
      strip.scrollTo({ left, behavior: "smooth" });
    }
  }, [selected?.id]);

  const selectedCount = selectedDownloadOutputs.length;
  const buttonText = controlledSelection
    ? downloadState === "downloading"
      ? `正在下载 ${selectedCount} 张…`
      : downloadState === "success"
        ? `再次下载 ${selectedCount} 张`
        : `下载已选 ${selectedCount} 张`
    : downloadState === "downloading"
      ? `正在下载 ${selectedCount} 张…`
      : downloadState === "success"
        ? `再次下载 ${selectedCount} 张`
        : `打包下载 ${selectedCount} 张`;

  return <>
  <section className="task-result-gallery" aria-label="实时结果画廊">
    {downloadOutputs.length > 0 ? <div className="task-result-actions">
      {selectedIndex >= 0 ? <span className="task-result-position" aria-live="polite">{selectedIndex + 1} / {outputs.length}</span> : null}
      {preview.state === "ready" && selected
        ? <a href={preview.url} download={selected.outputName} aria-label="下载当前图片">下载当前图片</a>
        : null}
      <button
        type="button"
        disabled={downloadState === "downloading" || selectedCount === 0}
        onClick={() => void downloadSelected()}
      >
        {buttonText}
      </button>
    </div> : null}
    <div className={`task-result-stage is-${preview.state}`}>
      {preview.state === "ready" ? <>
        <img
          src={preview.url}
          alt={preview.alt}
          title="双击放大"
          onDoubleClick={() => setExpanded(true)}
        />
        {controlledSelection && selected ? <label className="task-result-stage-check">
          <input
            type="checkbox"
            aria-label="勾选下载此图"
            checked={effectiveSelectedIds.has(selected.id)}
            onChange={() => onToggleDownload?.(selected.id)}
          />
          下载此图
        </label> : null}
      </> : null}
      {preview.state === "loading" ? <div className="task-gallery-state" role="status"><i aria-hidden="true" /><b>正在读取最新结果</b><span>图片完成后会自动出现在这里。</span></div> : null}
      {preview.state === "error" ? <div className="task-gallery-state"><b>预览加载失败</b><span>只重新读取结果，不会重新生成图片。</span><button type="button" onClick={() => setReloadKey((value) => value + 1)}>重新加载预览</button></div> : null}
      {preview.state === "idle" ? <div className="task-gallery-state"><b>{emptyMessage ?? "成功结果会在这里自动出现"}</b><span>{emptyMessage ? "可调整画面类型或结果状态继续查看。" : "当前任务仍在排队或生成中。"}</span></div> : null}
    </div>
    <DownloadStatus controller={downloadController} />
    {outputs.length > 0 ? <div
      ref={stripRef}
      className="task-result-strip"
      role="list"
      aria-label="已完成结果"
      onWheel={(event) => {
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if (!onNavigateResult || Math.abs(delta) < 10) return;
        event.preventDefault();
        onNavigateResult(delta > 0 ? 1 : -1);
      }}
    >
      {outputs.map((output) => <article
        ref={(node) => {
          if (node) resultRefs.current.set(output.id, node);
          else resultRefs.current.delete(output.id);
        }}
        key={output.id}
        role="listitem"
        aria-label={output.outputName}
        aria-pressed={output.id === selected?.id}
        className={`task-result-card${output.id === selected?.id ? " is-current" : ""}`}
      >
        {controlledSelection ? <input
          type="checkbox"
          aria-label={`勾选下载 ${output.outputName}`}
          checked={effectiveSelectedIds.has(output.id)}
          onChange={() => onToggleDownload?.(output.id)}
        /> : null}
        <button
          type="button"
          aria-label={output.outputName}
          aria-pressed={output.id === selected?.id}
          onClick={() => selectResult(output.id)}
        >
          <span>{resultKindLabel(output.kind)}</span>
          <b>{output.outputName}</b>
        </button>
      </article>)}
    </div> : null}
  </section>
  {expanded && preview.state === "ready" ? createPortal(
    <div className="result-lightbox" role="dialog" aria-modal="true" aria-label={`放大查看 ${preview.alt}`}>
      <button type="button" className="result-lightbox-close" aria-label="关闭放大图片" onClick={() => setExpanded(false)}>×</button>
      <img
        src={preview.url}
        alt={`放大查看：${preview.alt}`}
        onDoubleClick={() => setExpanded(false)}
      />
    </div>,
    document.body,
  ) : null}
  </>;
}
