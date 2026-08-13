import { useEffect, useMemo, useRef, useState } from "react";
import { PreviewQueue } from "../lib/preview-queue";
import {
  createResultDownloadQueue,
  downloadSingleResult,
  sanitizeWindowsFilename,
  type DownloadEnvironment,
  type DownloadGroup,
  type DownloadOutput,
} from "../lib/stream-download";
import { WorkbenchApiError } from "../lib/workbench-api";
import { createDownloadController } from "../lib/download-controller";
import { DownloadStatus } from "./DownloadStatus";
import type { ResultFilter, ResultSummaryGroup, TaskDetail, TaskStatus } from "./types";

type ResultLibraryApi = {
  listResults(type: ResultFilter, limit: number, signal?: AbortSignal): Promise<ResultSummaryGroup[]>;
  getTask(id: string, signal?: AbortSignal): Promise<TaskDetail>;
  fetchResult(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob>;
};

type PreviewState = { state: "loading" | "ready" | "error" | "expired"; url?: string };
type SofaKind = "replace" | "front" | "left45" | "right45" | "wide";

export type LibraryOutput = DownloadOutput & {
  kind?: SofaKind;
  label: string;
  sourceName: string;
  status: string;
  expiresAt: string | null;
};

export type LibraryScene = {
  name: string;
  position: number;
  sourceName: string;
  outputs: LibraryOutput[];
};

export type LibraryJob = {
  id: string;
  displayName: string;
  taskType: ResultSummaryGroup["taskType"];
  status: TaskStatus;
  createdAt: string;
  expiresAt: string | null;
  expired: boolean;
  scenes: LibraryScene[];
};

const ANGLES: Record<SofaKind, { order: number; number: string; label: string }> = {
  replace: { order: 0, number: "00", label: "替换基础图" },
  front: { order: 1, number: "01", label: "正面" },
  left45: { order: 2, number: "02", label: "左前45度" },
  right45: { order: 3, number: "03", label: "右前45度" },
  wide: { order: 4, number: "04", label: "远景" },
};

const isSofaKind = (kind: string): kind is SofaKind => Object.hasOwn(ANGLES, kind);
const fileStem = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
};

function sofaFileName(sourceName: string, kind: SofaKind): string {
  const angle = ANGLES[kind];
  const source = sanitizeWindowsFilename(fileStem(sourceName), "未命名场景");
  return `${source}_${angle.number}_${angle.label}.png`;
}

export function buildResultJobs(summaries: ResultSummaryGroup[], details: TaskDetail[]): LibraryJob[] {
  const detailsById = new Map(details.map((detail) => [detail.id, detail]));
  return summaries.map((summary) => {
    const detail = detailsById.get(summary.id);
    const outputsById = new Map(summary.outputs.map((output) => [output.id, output]));
    let scenes: LibraryScene[];

    if (summary.taskType === "sofa_pipeline") {
      const grouped = new Map<string, LibraryScene>();
      for (const step of detail?.steps ?? []) {
        if (!isSofaKind(step.kind)) continue;
        const indexed = outputsById.get(step.id);
        if (!indexed) continue;
        const position = Number.isFinite(step.position) ? Number(step.position) : indexed.position;
        const sourceName = step.sourceName?.trim() || detail?.displayName || "未命名场景";
        const sceneKey = `${position}:${step.sceneId ?? sourceName}`;
        let scene = grouped.get(sceneKey);
        if (!scene) {
          scene = { name: sourceName, position, sourceName, outputs: [] };
          grouped.set(sceneKey, scene);
        }
        const angle = ANGLES[step.kind];
        scene.outputs.push({
          jobId: summary.id,
          stepId: step.id,
          fileName: sofaFileName(sourceName, step.kind),
          order: angle.order,
          downloadable: indexed.downloadable,
          expired: summary.expired || indexed.expired,
          kind: step.kind,
          label: angle.label,
          sourceName,
          status: indexed.status,
          expiresAt: indexed.expiresAt,
        });
      }
      scenes = [...grouped.values()]
        .sort((a, b) => a.position - b.position || a.sourceName.localeCompare(b.sourceName, "zh-CN"))
        .map((scene) => ({ ...scene, outputs: scene.outputs.sort((a, b) => a.order - b.order) }));
    } else {
      const stepsById = new Map((detail?.steps ?? []).map((step) => [step.id, step]));
      const outputs = [...summary.outputs].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)).map((output) => {
        const step = stepsById.get(output.id);
        return {
          jobId: summary.id,
          stepId: output.id,
          fileName: sanitizeWindowsFilename(output.outputName, `V${output.position + 1}.png`),
          order: output.position,
          downloadable: output.downloadable,
          expired: summary.expired || output.expired,
          label: `V${output.position + 1}`,
          sourceName: step?.sourceName ?? output.outputName,
          status: output.status,
          expiresAt: output.expiresAt,
        };
      });
      scenes = [{ name: detail?.displayName || "生成结果", position: 0, sourceName: "生成结果", outputs }];
    }

    return {
      id: summary.id,
      displayName: detail?.displayName || summary.id,
      taskType: summary.taskType,
      status: summary.status,
      createdAt: summary.createdAt,
      expiresAt: summary.expiresAt,
      expired: summary.expired,
      scenes,
    };
  });
}

const FILTERS: Array<{ value: ResultFilter; label: string }> = [
  { value: "all", label: "全部结果" },
  { value: "image", label: "自由生图" },
  { value: "sofa", label: "批量替换" },
];

const STATUS: Partial<Record<TaskStatus, string>> = {
  draft: "草稿",
  queued: "排队中",
  running: "处理中",
  paused: "已暂停",
  stopped: "已停止",
  completed: "已完成",
  failed: "有失败",
};

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

export function ResultLibrary({
  api,
  selectedJobId,
  now = Date.now,
  downloadEnvironment,
}: {
  api: ResultLibraryApi;
  selectedJobId?: string;
  now?: () => number;
  downloadEnvironment?: DownloadEnvironment;
}) {
  const [filter, setFilter] = useState<ResultFilter>("all");
  const [jobs, setJobs] = useState<LibraryJob[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [previews, setPreviews] = useState<Record<string, PreviewState>>({});
  const [notice, setNotice] = useState("");
  const rootRef = useRef<HTMLElement>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const previewQueueRef = useRef(new PreviewQueue(4));
  const objectUrlsRef = useRef(new Set<string>());
  const loadPreviewRef = useRef<(key: string, jobId: string, stepId: string, retry?: boolean) => void>(() => undefined);
  const downloadController = useMemo(() => createDownloadController({ name: "结果库下载", createQueue: (inputs) => createResultDownloadQueue(inputs, (jobId, stepId, signal) => api.fetchResult(jobId, stepId, signal), downloadEnvironment) }), [api, downloadEnvironment]);
  const revokePreviews = () => {
    for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
    objectUrlsRef.current.clear();
  };

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState("loading");
    setError("");
    void api.listResults(filter, 60, controller.signal)
      .then(async (summaries) => {
        const details = await Promise.all(summaries.map((summary) => api.getTask(summary.id, controller.signal)));
        if (!active) return;
        setJobs(buildResultJobs(summaries, details));
        setState("ready");
      })
      .catch((reason) => {
        if (!active || controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "结果库读取失败");
        setState("error");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [api, filter, reloadKey]);

  useEffect(() => {
    previewQueueRef.current.abortAll();
    revokePreviews();
    setPreviews({});
    return () => {
      previewQueueRef.current.abortAll();
      revokePreviews();
    };
  }, [selectedJobId, filter]);

  loadPreviewRef.current = (key, jobId, stepId, retry = false) => {
    setPreviews((current) => ({ ...current, [key]: { state: "loading" } }));
    const loader = (signal: AbortSignal) => api.fetchResult(jobId, stepId, signal);
    const promise = retry
      ? previewQueueRef.current.retry(key, loader)
      : previewQueueRef.current.enqueue(key, loader);
    void promise.then((blob) => {
      const url = URL.createObjectURL(blob);
      objectUrlsRef.current.add(url);
      setPreviews((current) => ({ ...current, [key]: { state: "ready", url } }));
    }).catch((reason) => {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      const expired = reason instanceof WorkbenchApiError && reason.status === 410;
      setPreviews((current) => ({ ...current, [key]: { state: expired ? "expired" : "error" } }));
    });
  };

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target as HTMLElement;
        const key = element.dataset.previewKey;
        const jobId = element.dataset.jobId;
        const stepId = element.dataset.stepId;
        if (!key || !jobId || !stepId) continue;
        observer.unobserve(element);
        loadPreviewRef.current(key, jobId, stepId);
      }
    }, { rootMargin: "600px 0px" });
    observerRef.current = observer;
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [api]);

  useEffect(() => {
    const observer = observerRef.current;
    if (!observer || !rootRef.current) return;
    rootRef.current.querySelectorAll<HTMLElement>("[data-preview-key]").forEach((element) => observer.observe(element));
  }, [jobs, previews]);

  const fetchResult = (jobId: string, stepId: string, signal?: AbortSignal) => api.fetchResult(jobId, stepId, signal);
  const downloadOne = async (output: LibraryOutput) => {
    setNotice("");
    try {
      await downloadSingleResult(output, fetchResult, downloadEnvironment);
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : "下载失败");
    }
  };
  const downloadGroups = async (groups: LibraryScene[]) => {
    setNotice("");
    const inputs = groups.flatMap((group) => group.outputs
      .filter((output) => output.downloadable && !output.expired)
      .map((output) => ({ id: `${output.jobId}:${output.stepId}`, groupName: group.name, jobId: output.jobId, stepId: output.stepId, fileName: output.fileName, order: output.order, downloadable: output.downloadable, expired: output.expired })));
    if (inputs.length === 0) { setNotice("没有可下载的结果"); return; }
    await downloadController.start(inputs);
    const failed = downloadController.getSnapshot().failed;
    if (failed > 0) setNotice(`${failed} 个结果下载失败，可仅重试失败项`);
  };

  return (
    <section className="result-library page-stack" ref={rootRef}>
      <header className="result-library-toolbar">
        <div>
          <p className="eyebrow">RESULT LIBRARY</p>
          <h1>结果库</h1>
          <p>真实任务结果保留 24 小时，请及时下载。</p>
        </div>
        <nav aria-label="结果筛选">
          {FILTERS.map((item) => (
            <button key={item.value} type="button" aria-pressed={filter === item.value} onClick={() => setFilter(item.value)}>
              {item.label}
            </button>
          ))}
        </nav>
        <div className="result-library-actions">
          <button type="button" onClick={() => setReloadKey((value) => value + 1)}>刷新</button>
          <button type="button" disabled={!jobs.some((job) => job.scenes.some((scene) => scene.outputs.some((output) => output.downloadable && !output.expired)))} onClick={() => void downloadGroups(jobs.flatMap((job) => job.scenes))}>批量下载</button>
        </div>
      </header>

      {notice ? <p className="result-notice" role="status">{notice}</p> : null}
      <DownloadStatus controller={downloadController} />
      {state === "loading" ? <p role="status">正在读取结果…</p> : null}
      {state === "error" ? <section className="connection-state compact" role="alert"><h2>结果库连接中断</h2><p>{error}</p><button type="button" onClick={() => setReloadKey((value) => value + 1)}>重试加载</button></section> : null}
      {state === "ready" && jobs.length === 0 ? <section className="empty-panel"><h2>暂无结果</h2><p>当前筛选下没有真实任务结果。</p></section> : null}

      <div className="result-library-jobs">
        {jobs.map((job, jobIndex) => (
          <details
            key={job.id}
            className="result-job"
            aria-label={`结果任务 ${job.id}`}
            open={job.id === selectedJobId || (!selectedJobId && jobIndex === 0) || undefined}
          >
            <summary>
              <span><b>{job.displayName}</b><small>{job.id}</small></span>
              <span className={`status-pill task-${job.status}`}>{STATUS[job.status] ?? job.status}</span>
              <span>{job.expiresAt ? `到期 ${formatTime(job.expiresAt)}` : "结果生成后保留 24 小时"}</span>
            </summary>
            <div className="result-scenes">
              {job.scenes.map((scene) => (
                <details key={`${scene.position}:${scene.sourceName}`} className="result-scene" aria-label={`场景 ${scene.sourceName}`} open>
                  <summary>
                    <span><b>{scene.sourceName}</b><small>{scene.outputs.length} 个输出</small></span>
                    <button type="button" disabled={!scene.outputs.some((output) => output.downloadable && !output.expired)} onClick={(event) => { event.preventDefault(); void downloadGroups([scene]); }}>下载场景 ZIP {scene.sourceName}</button>
                  </summary>
                  <ol>
                    {scene.outputs.map((output) => {
                      const key = `${output.jobId}:${output.stepId}`;
                      const preview = previews[key];
                      const canPreview = output.status === "succeeded" && output.downloadable && !output.expired;
                      return (
                        <li
                          key={output.stepId}
                          className="result-output"
                          data-preview-key={canPreview && !preview ? key : undefined}
                          data-job-id={canPreview && !preview ? output.jobId : undefined}
                          data-step-id={canPreview && !preview ? output.stepId : undefined}
                        >
                          <div className="result-preview">
                            {preview?.state === "ready" && preview.url ? <img src={preview.url} alt={`${output.sourceName} ${output.label}`} /> : null}
                            {!preview && canPreview ? <span>进入可见区域后加载</span> : null}
                            {preview?.state === "loading" ? <span>正在加载预览…</span> : null}
                            {preview?.state === "expired" ? <span>结果已过期</span> : null}
                            {preview?.state === "error" ? <span>预览加载失败</span> : null}
                            {(preview?.state === "error" || preview?.state === "expired") ? <button type="button" aria-label={`重试预览 ${output.fileName}`} onClick={() => loadPreviewRef.current(key, output.jobId, output.stepId, true)}>重试</button> : null}
                            {output.expired ? <span>结果已过期</span> : null}
                          </div>
                          <div><b>{output.label}</b><small>{output.fileName}</small><span>{output.status}</span></div>
                          <button type="button" disabled={!output.downloadable || !!output.expired} onClick={() => void downloadOne(output)}>下载 {output.fileName}</button>
                        </li>
                      );
                    })}
                  </ol>
                </details>
              ))}
            </div>
          </details>
        ))}
      </div>
      <time dateTime={new Date(now()).toISOString()} hidden />
    </section>
  );
}
