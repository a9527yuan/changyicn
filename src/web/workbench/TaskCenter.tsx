import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type WheelEvent } from "react";
import { WorkbenchApiError } from "../lib/workbench-api";
import { BridgePerformanceStatus } from "./BridgePerformanceStatus";
import { statusLabel, typeLabel } from "./DashboardPage";
import { SceneReviewDrawer } from "./SceneReviewDrawer";
import { clearResultSelection, selectVisibleResults, toggleResultSelection } from "./result-selection";
import { TaskDeleteDialog } from "./TaskDeleteDialog";
import { TaskResultGallery, resultKindLabel } from "./TaskResultGallery";
import type { BridgeStatus } from "./service-status";
import type { TaskDetail, TaskListFilters, TaskSummary, TaskType } from "./types";
import type { SceneReview } from "./types";

type TaskCenterApi = {
  listTasks(filters: TaskListFilters, signal?: AbortSignal): Promise<TaskSummary[]>;
  getBridgeStatus(signal?: AbortSignal): Promise<BridgeStatus>;
  getTask(id: string, signal?: AbortSignal): Promise<TaskDetail>;
  controlJob(id: string, action: "pause" | "resume" | "stop"): Promise<unknown>;
  retryStep(jobId: string, stepId: string, taskType: TaskType): Promise<unknown>;
  fetchResult?(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob>;
  updateSceneReview?(jobId: string, sceneId: string, finalText: string): Promise<SceneReview>;
  regenerateSceneReview?(jobId: string, sceneId: string): Promise<SceneReview>;
  deleteTask?(id: string, signal?: AbortSignal): Promise<{ kind: "deleted"; id: string }>;
};
type InFlight = { key: string; controller: AbortController; promise: Promise<void> };
type InFlightRef = { current: InFlight | null };
type ControllerRef = { current: AbortController | null };
const TASK_TYPE_FILTERS = ["all", "sofa_pipeline", "image_generation", "image_reference_edit"] as const;
const TASK_STATUS_FILTERS = ["all", "queued", "running", "paused", "completed", "failed", "stopped"] as const;
type ResultKindFilter = "all" | "replace" | "front" | "left45" | "right45" | "side" | "close" | "wide";
type ResultStatusFilter = "all" | "succeeded" | "failed";
function steppedFilter<T extends string>(values: readonly T[], current: T, offset: number): T {
  const index = Math.max(0, values.indexOf(current));
  return values[Math.max(0, Math.min(values.length - 1, index + offset))];
}
function filterKeyOffset(event: KeyboardEvent<HTMLSelectElement>): number | null {
  if (event.key === "ArrowLeft") return -1;
  if (event.key === "ArrowRight") return 1;
  return null;
}

const RESULT_KEY_OFFSETS = { ArrowLeft: -1, ArrowRight: 1 } as const;
const RESULT_WHEEL_DELAY_MS = 300;
function shouldIgnoreResultShortcut(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const interactive = target.closest('button,input,textarea,select,a,[contenteditable],[role="button"]');
  if (!interactive) return false;
  return !target.closest('.task-result-strip button,.task-result-strip input,.task-result-stage-check input,.step-list [role="button"]');
}

function abortInFlight(ref: InFlightRef, key?: string) {
  const current = ref.current;
  if (!current || (key !== undefined && current.key !== key)) return;
  ref.current = null;
  current.controller.abort();
}

function abortController(ref: ControllerRef) {
  const current = ref.current;
  if (!current) return;
  ref.current = null;
  current.abort();
}

export function mergeTaskDetail(current: TaskDetail | null, next: TaskDetail): TaskDetail {
  if (!current || current.id !== next.id || (!current.sceneReviews && !next.sceneReviews)) return next;
  const merged = new Map((next.sceneReviews ?? []).map((review) => [review.sceneId, review]));
  for (const review of current.sceneReviews ?? []) {
    const incoming = merged.get(review.sceneId);
    if (!incoming || Date.parse(review.updatedAt) > Date.parse(incoming.updatedAt)) merged.set(review.sceneId, review);
  }
  return { ...next, sceneReviews: [...merged.values()].sort((left, right) => left.position - right.position) };
}

export function TaskCenter({ api, initialTaskId, onSelectTask, onViewResults: _onViewResults }: {
  api: TaskCenterApi;
  initialTaskId?: string;
  onSelectTask: (id: string) => void;
  onViewResults: (id: string) => void;
}) {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [bridge, setBridge] = useState<BridgeStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [selectedId, setSelectedId] = useState(initialTaskId ?? "");
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [selectedResultId, setSelectedResultId] = useState("");
  const [detailError, setDetailError] = useState(false);
  const [type, setType] = useState<TaskType | "all">("all");
  const [status, setStatus] = useState<TaskSummary["status"] | "all">("all");
  const [search, setSearch] = useState("");
  const [lockedJobs, setLockedJobs] = useState<string[]>([]);
  const [resultKind, setResultKind] = useState<ResultKindFilter>("all");
  const [resultStatus, setResultStatus] = useState<ResultStatusFilter>("all");
  const [selectedDownloadIds, setSelectedDownloadIds] = useState<Set<string>>(() => new Set());
  const [inspectorTab, setInspectorTab] = useState<"activity" | "review">("activity");
  const [actionError, setActionError] = useState<{ jobId: string; message: string } | null>(null);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const stepType = (offset: number) => setType((current) => steppedFilter(TASK_TYPE_FILTERS, current, offset));
  const stepStatus = (offset: number) => setStatus((current) => steppedFilter(TASK_STATUS_FILTERS, current, offset));
  const handleFilterWheel = (event: WheelEvent<HTMLSelectElement>, step: (offset: number) => void) => {
    if (Math.abs(event.deltaY) < 10) return;
    event.preventDefault();
    step(event.deltaY > 0 ? 1 : -1);
  };
  const handleFilterKey = (event: KeyboardEvent<HTMLSelectElement>, step: (offset: number) => void) => {
    const offset = filterKeyOffset(event);
    if (offset === null) return;
    event.preventDefault();
    step(offset);
  };
  const listInFlight = useRef<InFlight | null>(null);
  const bridgeInFlight = useRef<AbortController | null>(null);
  const detailInFlight = useRef<InFlight | null>(null);
  const mutationLocks = useRef(new Map<string, symbol>());
  const activityListRef = useRef<HTMLElement>(null);
  const activityResultRefs = useRef(new Map<string, HTMLElement>());
  const lastResultWheelAt = useRef(Number.NEGATIVE_INFINITY);
  const alive = useRef(true);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  useEffect(() => {
    const next = initialTaskId ?? "";
    if (next === selectedIdRef.current) return;
    abortInFlight(detailInFlight);
    selectedIdRef.current = next;
    setSelectedId(next);
    setDetail(null);
    setDetailError(false);
    setActionError(null);
  }, [initialTaskId]);

  const loadTasks = useCallback((force = false) => {
    const key = "all:all:500";
    const current = listInFlight.current;
    if (current) {
      if (!force && current.key === key && !current.controller.signal.aborted) return current.promise;
      abortInFlight(listInFlight);
    }
    if (!force && document.hidden) return Promise.resolve();
    abortController(bridgeInFlight);
    const controller = new AbortController();
    const record: InFlight = { key, controller, promise: Promise.resolve() };
    listInFlight.current = record;
    bridgeInFlight.current = controller;

    void api.getBridgeStatus(controller.signal).then((next) => {
      if (!controller.signal.aborted && alive.current && bridgeInFlight.current === controller) setBridge(next);
    }).catch(() => undefined).finally(() => {
      if (bridgeInFlight.current === controller) bridgeInFlight.current = null;
    });

    const request = api.listTasks({ status: "all", type: "all", limit: 500 }, controller.signal).then((next) => {
      if (!controller.signal.aborted && alive.current && listInFlight.current === record) {
        setTasks(next);
        setListError(false);
        setCheckedIds((currentIds) => currentIds.filter((id) => next.some((task) => task.id === id)));
      }
    }).catch(() => {
      if (!controller.signal.aborted && alive.current && listInFlight.current === record) setListError(true);
    }).finally(() => {
      const isCurrent = listInFlight.current === record;
      if (isCurrent) listInFlight.current = null;
      if (isCurrent && alive.current) setLoading(false);
    });
    record.promise = request;
    return request;
  }, [api]);
  const loadDetailFor = useCallback((jobId: string, force = false) => {
    if (!jobId) return Promise.resolve();
    const current = detailInFlight.current;
    if (current) {
      if (!force && current.key === jobId && !current.controller.signal.aborted) return current.promise;
      abortInFlight(detailInFlight);
    }
    if (!force && document.hidden) return Promise.resolve();
    const controller = new AbortController();
    const record: InFlight = { key: jobId, controller, promise: Promise.resolve() };
    const request = api.getTask(jobId, controller.signal).then((next) => {
      if (!controller.signal.aborted && alive.current && detailInFlight.current === record && selectedIdRef.current === jobId) {
        setDetail((currentDetail) => mergeTaskDetail(currentDetail, next));
        setDetailError(false);
      }
    }).catch(() => {
      if (!controller.signal.aborted && alive.current && detailInFlight.current === record && selectedIdRef.current === jobId) setDetailError(true);
    }).finally(() => {
      if (detailInFlight.current === record) detailInFlight.current = null;
    });
    record.promise = request;
    detailInFlight.current = record;
    return request;
  }, [api]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortInFlight(listInFlight);
      abortController(bridgeInFlight);
      abortInFlight(detailInFlight);
    };
  }, []);

  useEffect(() => {
    void loadTasks(true);
    const timer = window.setInterval(() => { if (!document.hidden) void loadTasks(); }, 10_000);
    const visibility = () => {
      if (document.hidden) {
        abortInFlight(listInFlight);
        abortController(bridgeInFlight);
      } else {
        void loadTasks(true);
      }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      abortInFlight(listInFlight);
      abortController(bridgeInFlight);
    };
  }, [loadTasks]);
  useEffect(() => {
    if (!selectedId) {
      abortInFlight(detailInFlight);
      setDetail(null);
      return;
    }
    void loadDetailFor(selectedId, true);
    const timer = window.setInterval(() => { if (!document.hidden) void loadDetailFor(selectedId); }, 10_000);
    const visibility = () => document.hidden ? abortInFlight(detailInFlight, selectedId) : void loadDetailFor(selectedId, true);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      abortInFlight(detailInFlight, selectedId);
    };
  }, [selectedId, loadDetailFor]);

  const visibleTasks = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("zh-CN");
    return tasks.filter((task) => type === "all" || task.taskType === type)
      .filter((task) => status === "all" || task.status === status)
      .filter((task) => !term || task.displayName.toLocaleLowerCase("zh-CN").includes(term) || task.id.toLocaleLowerCase().includes(term));
  }, [tasks, type, status, search]);
  const visibleSteps = useMemo(() => (detail?.steps ?? []).filter((step) => resultKind === "all" || step.kind === resultKind).filter((step) => resultStatus === "all" || step.status === resultStatus), [detail?.steps, resultKind, resultStatus]);
  const availableResults = useMemo(() => visibleSteps.filter((step) => step.status === "succeeded" && step.downloadable && !step.expired), [visibleSteps]);

  useEffect(() => {
    setSelectedDownloadIds(clearResultSelection());
    setInspectorTab("activity");
  }, [selectedId]);

  useEffect(() => {
    setSelectedResultId((current) => availableResults.some((step) => step.id === current) ? current : current ? availableResults[0]?.id ?? "" : availableResults.at(-1)?.id ?? "");
  }, [availableResults]);

  const selectedStep = detail?.steps.find((step) => step.id === selectedResultId);
  const selectedReview = selectedStep?.sceneId ? detail?.sceneReviews?.find((review) => review.sceneId === selectedStep.sceneId) : undefined;

  const navigateResult = useCallback((offset: number) => {
    if (availableResults.length === 0) return;
    setSelectedResultId((currentId) => {
      const current = availableResults.findIndex((step) => step.id === currentId);
      const start = current >= 0 ? current : availableResults.length - 1;
      const next = (start + offset + availableResults.length) % availableResults.length;
      return availableResults[next].id;
    });
  }, [availableResults]);

  const navigateResultByWheel = useCallback((offset: number) => {
    const now = Date.now();
    if (now - lastResultWheelAt.current < RESULT_WHEEL_DELAY_MS) return;
    lastResultWheelAt.current = now;
    navigateResult(offset);
  }, [navigateResult]);

  const toggleDownload = useCallback((id: string) => {
    setSelectedDownloadIds((current) => toggleResultSelection(current, id));
  }, []);

  useEffect(() => {
    const handleResultKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || shouldIgnoreResultShortcut(event.target) || availableResults.length === 0) return;
      if (event.code === "Space" || event.key === " ") {
        const current = availableResults.find((step) => step.id === selectedResultId);
        if (!current) return;
        event.preventDefault();
        event.stopPropagation();
        toggleDownload(current.id);
        return;
      }
      const offset = RESULT_KEY_OFFSETS[event.key as keyof typeof RESULT_KEY_OFFSETS];
      if (offset === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      navigateResult(offset);
    };
    document.addEventListener("keydown", handleResultKey, true);
    window.addEventListener("keydown", handleResultKey);
    return () => {
      document.removeEventListener("keydown", handleResultKey, true);
      window.removeEventListener("keydown", handleResultKey);
    };
  }, [availableResults, navigateResult, selectedResultId, toggleDownload]);

  useEffect(() => {
    const list = activityListRef.current;
    const node = activityResultRefs.current.get(selectedResultId);
    if (list && node && typeof list.scrollTo === "function") {
      const top = Math.max(0, node.offsetTop - (list.clientHeight - node.offsetHeight) / 2);
      list.scrollTo({ top, behavior: "smooth" });
    }
  }, [selectedResultId]);

  const selectedSummary = tasks.find((task) => task.id === selectedId);
  const allVisibleChecked = visibleTasks.length > 0 && visibleTasks.every((task) => checkedIds.includes(task.id));

  const select = (id: string) => {
    if (id === selectedIdRef.current) return;
    abortInFlight(detailInFlight);
    selectedIdRef.current = id;
    setSelectedId(id);
    setDetail(null);
    setDetailError(false);
    setActionError(null);
    onSelectTask(id);
  };
  const runMutation = async (jobId: string, label: string, operation: () => Promise<unknown>) => {
    if (mutationLocks.current.has(jobId)) return;
    const token = Symbol(jobId);
    mutationLocks.current.set(jobId, token);
    setLockedJobs((current) => current.includes(jobId) ? current : [...current, jobId]);
    setActionError(null);
    try {
      await operation();
    } catch (error) {
      if (alive.current) setActionError({ jobId, message: mutationError(label, error) });
    } finally {
      if (alive.current) {
        const refreshes: Array<Promise<void>> = [loadTasks(true)];
        if (selectedIdRef.current === jobId) refreshes.push(loadDetailFor(jobId, true));
        await Promise.allSettled(refreshes);
      }
      if (mutationLocks.current.get(jobId) === token) {
        mutationLocks.current.delete(jobId);
        if (alive.current) setLockedJobs((current) => current.filter((id) => id !== jobId));
      }
    }
  };
  const control = (action: "pause" | "resume" | "stop") => {
    if (!selectedId) return;
    const labels = { pause: "暂停", resume: "继续", stop: "停止" };
    void runMutation(selectedId, labels[action], () => api.controlJob(selectedId, action));
  };
  const retry = (stepId: string) => {
    if (!detail) return;
    void runMutation(detail.id, "重试", () => api.retryStep(detail.id, stepId, detail.taskType));
  };
  const mutationBusy = !!detail && lockedJobs.includes(detail.id);
  const updateLocalReview = useCallback((review: SceneReview) => {
    setDetail((current) => current ? {
      ...current,
      sceneReviews: [...(current.sceneReviews ?? []).filter((item) => item.sceneId !== review.sceneId), review]
        .sort((left, right) => left.position - right.position),
    } : current);
  }, []);
  const saveSceneReview = useCallback((sceneId: string, finalText: string) => {
    if (!api.updateSceneReview || !selectedIdRef.current) return Promise.reject(new Error("scene-review-unavailable"));
    return api.updateSceneReview(selectedIdRef.current, sceneId, finalText);
  }, [api]);
  const regenerateSceneReview = useCallback((sceneId: string) => {
    if (!api.regenerateSceneReview || !selectedIdRef.current) return Promise.reject(new Error("scene-review-unavailable"));
    return api.regenerateSceneReview(selectedIdRef.current, sceneId);
  }, [api]);


  const confirmDelete = async () => {
    if (!deleteIds?.length || !api.deleteTask || deleting) return;
    setDeleting(true);
    setDeleteError("");
    const succeeded: string[] = [];
    const failed: string[] = [];
    const queue = [...deleteIds];
    const worker = async () => {
      while (queue.length) {
        const id = queue.shift();
        if (!id) return;
        try {
          await api.deleteTask!(id);
          succeeded.push(id);
        } catch {
          failed.push(id);
        }
      }
    };
    await Promise.allSettled(Array.from({ length: Math.min(2, deleteIds.length) }, () => worker()));
    if (alive.current) {
      setTasks((current) => current.filter((task) => !succeeded.includes(task.id)));
      setCheckedIds((current) => current.filter((id) => !succeeded.includes(id)));
      if (succeeded.includes(selectedIdRef.current)) {
        abortInFlight(detailInFlight);
        selectedIdRef.current = "";
        setSelectedId("");
        setDetail(null);
        onSelectTask("");
      }
      setDeleteError(failed.length ? `${failed.length} 个任务删除失败，网站记录和结果仍保留，请稍后重试。` : "");
      setDeleteIds(null);
      setDeleting(false);
    }
  };

  return <div className="page-stack task-center">
    <header className="page-heading results-heading"><p className="eyebrow">RESULTS</p><h1>结果</h1><p>历史任务、实时进度和已完成图片集中在这里。</p></header>
    <section className="task-filters" aria-label="任务筛选">
      <div className="task-filter-stepper"><button type="button" aria-label="上一个任务类型" disabled={type === TASK_TYPE_FILTERS[0]} onClick={() => stepType(-1)}>‹</button><label>任务类型<select aria-label="任务类型" value={type} onChange={(event) => setType(event.target.value as TaskType | "all")} onWheel={(event) => handleFilterWheel(event, stepType)} onKeyDown={(event) => handleFilterKey(event, stepType)}><option value="all">全部类型</option><option value="sofa_pipeline">批量洗图</option><option value="image_generation">提示词生图</option><option value="image_reference_edit">参考图编辑</option></select></label><button type="button" aria-label="下一个任务类型" disabled={type === TASK_TYPE_FILTERS.at(-1)} onClick={() => stepType(1)}>›</button></div>
      <div className="task-filter-stepper"><button type="button" aria-label="上一个任务状态" disabled={status === TASK_STATUS_FILTERS[0]} onClick={() => stepStatus(-1)}>‹</button><label>任务状态<select aria-label="任务状态" value={status} onChange={(event) => setStatus(event.target.value as TaskSummary["status"] | "all")} onWheel={(event) => handleFilterWheel(event, stepStatus)} onKeyDown={(event) => handleFilterKey(event, stepStatus)}><option value="all">全部状态</option><option value="queued">排队中</option><option value="running">运行中</option><option value="paused">已暂停</option><option value="completed">已完成</option><option value="failed">失败</option><option value="stopped">已停止</option></select></label><button type="button" aria-label="下一个任务状态" disabled={status === TASK_STATUS_FILTERS.at(-1)} onClick={() => stepStatus(1)}>›</button></div>
      <label className="task-search">搜索任务<input aria-label="搜索任务" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="名称或任务 ID" /></label>
      <button type="button" className="quiet-action" onClick={() => void loadTasks(true)}>刷新</button>
    </section>
    {api.deleteTask ? <section className="task-selection-tools" aria-label="批量操作">
      <label><input type="checkbox" aria-label="全选当前任务" checked={allVisibleChecked} onChange={() => setCheckedIds((current) => allVisibleChecked ? current.filter((id) => !visibleTasks.some((task) => task.id === id)) : Array.from(new Set([...current, ...visibleTasks.map((task) => task.id)])))} />全选当前</label>
      <span>已选 {checkedIds.length} 个</span>
      <button type="button" className="danger-action" disabled={!checkedIds.length} onClick={() => setDeleteIds(checkedIds)}>删除所选（{checkedIds.length}）</button>
    </section> : null}
    {deleteError ? <p className="task-delete-error" role="alert">{deleteError}</p> : null}
    {listError ? <section className="connection-state compact" role="alert"><h2>连接中断</h2><p>任务列表暂时无法更新，已显示最后一次成功读取的内容。</p><button type="button" onClick={() => void loadTasks(true)}>重试</button></section> : null}
    <div className="task-layout results-workspace">
      <section className="task-list-panel" aria-label="任务列表">
        {loading ? <p role="status">正在加载任务…</p> : visibleTasks.length === 0 ? <div className="dashboard-empty"><h2>暂无任务</h2><p>请到“上传”页面提交新的图片任务。</p></div> : visibleTasks.map((task) => <article className="task-row-shell" key={task.id}>
          {api.deleteTask ? <input type="checkbox" aria-label={`选择任务 ${task.displayName}`} checked={checkedIds.includes(task.id)} onChange={() => setCheckedIds((current) => current.includes(task.id) ? current.filter((id) => id !== task.id) : [...current, task.id])} /> : null}
          <button type="button" className="task-row" aria-current={task.id === selectedId ? "true" : undefined} onClick={() => select(task.id)} aria-label={`${task.displayName}，${statusLabel(task.status)}`}>
            <span className={`task-dot task-${task.status}`} /><span className="task-row-copy"><b>{task.displayName}</b><small>{typeLabel(task.taskType)} · {statusLabel(task.status)} · {formatTime(task.updatedAt)}</small>{["queued", "running", "paused"].includes(task.status) ? <BridgePerformanceStatus bridge={bridge} task={task} compact /> : null}<progress max={Math.max(1, task.total)} value={task.succeeded + task.failed} aria-label={`${task.displayName}进度`} /></span><span className="task-row-numbers"><b>{task.succeeded}/{task.total}</b>{task.queuePosition ? <small>队列第 {task.queuePosition} 位</small> : <small>失败 {task.failed}</small>}</span>
          </button>
        </article>)}
      </section>
      <section className="task-detail-panel" aria-label="任务详情">
        {!selectedId ? <div className="dashboard-empty"><h2>选择一个任务</h2><p>查看已出图片、实时进度和任务操作。</p></div> : detailError ? <div className="connection-state compact" role="alert"><h2>详情连接中断</h2><button type="button" onClick={() => void loadDetailFor(selectedId, true)}>重试</button></div> : !detail ? <p role="status">正在读取任务详情…</p> : <>
          <header className="task-detail-header"><div><small>{typeLabel(detail.taskType)}</small><h2>{selectedSummary?.displayName ?? detail.displayName}</h2><p>{detail.id}</p></div><span className={`status-pill task-${detail.status}`}>{statusLabel(detail.status)}</span></header>
          {selectedSummary ? <BridgePerformanceStatus bridge={bridge} task={selectedSummary} /> : null}
          {selectedSummary ? <dl className="detail-stats"><div><dt>总计</dt><dd>{selectedSummary.total}</dd></div><div><dt>成功</dt><dd>{selectedSummary.succeeded}</dd></div><div><dt>失败</dt><dd>{selectedSummary.failed}</dd></div><div><dt>处理中</dt><dd>{selectedSummary.pending + selectedSummary.claimed}</dd></div></dl> : null}
          {actionError?.jobId === detail.id ? <p className="task-action-error" role="status" aria-live="polite">{actionError.message}</p> : null}
          <section className="result-view-filters" aria-label="画面筛选">
            <label>画面类型<select aria-label="画面类型" value={resultKind} onChange={(event) => setResultKind(event.target.value as ResultKindFilter)}><option value="all">全部画面</option><option value="replace">基础图</option><option value="front">正面</option><option value="left45">左前45度</option><option value="right45">右前45度</option><option value="side">侧面</option><option value="close">近景</option><option value="wide">远景</option></select></label>
            <label>结果状态<select aria-label="结果状态" value={resultStatus} onChange={(event) => setResultStatus(event.target.value as ResultStatusFilter)}><option value="all">全部状态</option><option value="succeeded">成功</option><option value="failed">失败</option></select></label>
            <span className="result-selection-count">已选 {selectedDownloadIds.size} 张</span>
            <button type="button" onClick={() => setSelectedDownloadIds((current) => selectVisibleResults(current, availableResults.map((step) => step.id)))}>全选当前筛选</button>
            <button type="button" disabled={selectedDownloadIds.size === 0} onClick={() => setSelectedDownloadIds(clearResultSelection())}>全部不选</button>
            <div className="result-navigation-actions">
              <button type="button" aria-label="上一张" disabled={availableResults.length < 2} onClick={() => navigateResult(-1)}>← 上一张</button>
              <button type="button" aria-label="下一张" disabled={availableResults.length < 2} onClick={() => navigateResult(1)}>下一张 →</button>
            </div>
          </section>
          <div className="task-live-layout">
            <div className="task-result-pane">
              {api.fetchResult ? <TaskResultGallery api={api as TaskCenterApi & { fetchResult(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob> }} jobId={detail.id} taskName={selectedSummary?.displayName ?? detail.displayName} steps={visibleSteps} downloadSteps={detail.steps} sceneReviews={detail.sceneReviews} selectedResultId={selectedResultId} onSelectResult={setSelectedResultId} onNavigateResult={navigateResultByWheel} selectedDownloadIds={selectedDownloadIds} onToggleDownload={toggleDownload} emptyMessage="筛选结果中没有可预览图片" /> : <section className="task-result-gallery"><div className="task-result-stage"><div className="task-gallery-state"><b>成功结果会在这里自动出现</b><span>当前任务仍在排队或生成中。</span></div></div></section>}
              <aside className="task-activity-panel task-inspector-panel" aria-label="任务检查区">
              <div className="task-inspector-tabs" role="tablist" aria-label="结果检查">
                <button type="button" role="tab" aria-selected={inspectorTab === "activity"} onClick={() => setInspectorTab("activity")}>处理明细</button>
                <button type="button" role="tab" aria-selected={inspectorTab === "review"} onClick={() => setInspectorTab("review")}>买家秀评价</button>
              </div>
              {inspectorTab === "activity" ? <>
              <div className="task-controls">
                {["queued", "running"].includes(detail.status) ? <button type="button" disabled={mutationBusy} onClick={() => control("pause")}>暂停</button> : null}
                {detail.status === "paused" ? <button type="button" disabled={mutationBusy} onClick={() => control("resume")}>继续</button> : null}
                {["queued", "running", "paused"].includes(detail.status) ? <button type="button" className="danger-action" disabled={mutationBusy} onClick={() => control("stop")}>停止</button> : null}
                {api.deleteTask ? <button type="button" className="danger-action" disabled={mutationBusy} onClick={() => setDeleteIds([detail.id])}>删除当前任务</button> : null}
              </div>
              <section ref={activityListRef} className="step-list" aria-label="处理步骤" onWheel={(event) => { if (Math.abs(event.deltaY) < 10) return; event.preventDefault(); navigateResultByWheel(event.deltaY > 0 ? 1 : -1); }}><h3>任务动态</h3>{visibleSteps.length === 0 ? <p>当前筛选没有结果</p> : visibleSteps.map((step) => {
                const selectable = step.status === "succeeded" && !!step.downloadable && !step.expired;
                return <article ref={(node) => { if (node) activityResultRefs.current.set(step.id, node); else activityResultRefs.current.delete(step.id); }} key={step.id} role={selectable ? "button" : undefined} tabIndex={selectable ? 0 : undefined} aria-current={step.id === selectedResultId ? "true" : undefined} onClick={() => { if (selectable) setSelectedResultId(step.id); }} onKeyDown={(event) => { if (selectable && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); setSelectedResultId(step.id); } }}><span className={`task-dot task-${step.status}`} /><span><b>{step.outputName}</b><small>{resultKindLabel(step.kind)} · {step.status}{step.error ? ` · ${step.error}` : ""}</small></span>{step.status === "failed" ? <button type="button" aria-label={`重试 ${step.outputName}`} disabled={mutationBusy} onClick={() => retry(step.id)}>重试</button> : null}</article>;
              })}</section>
              <p className="task-retention-note"><b>到期彻底删除</b><span>结果保留 24 小时，随后删除图片、任务、日志和关联信息。</span></p>
              </> : selectedReview && api.updateSceneReview && api.regenerateSceneReview
                ? <SceneReviewDrawer review={selectedReview} onSaveFinal={saveSceneReview} onRegenerate={regenerateSceneReview} onReviewChange={updateLocalReview} />
                : <div className="task-inspector-empty"><b>当前图片暂无买家秀评价</b><span>选择一张带场景信息的成功图片后，可在这里编辑最终随下载保存的评价正文。</span></div>}
              </aside>
            </div>
          </div>
        </>}
      </section>
    </div>
    {deleteIds ? <TaskDeleteDialog count={deleteIds.length} busy={deleting} onCancel={() => { if (!deleting) setDeleteIds(null); }} onConfirm={() => void confirmDelete()} /> : null}
  </div>;
}

function mutationError(label: string, error: unknown) {
  if (error instanceof WorkbenchApiError) return `${label}失败：${error.message}`;
  return `${label}失败，请稍后重试`;
}
const formatTime = (value: string) => new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
