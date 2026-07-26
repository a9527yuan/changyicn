import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WorkbenchApiError } from "../lib/workbench-api";
import { statusLabel, typeLabel } from "./DashboardPage";
import { TaskResultGallery } from "./TaskResultGallery";
import type { TaskDetail, TaskListFilters, TaskSummary, TaskType } from "./types";

type TaskCenterApi = {
  listTasks(filters: TaskListFilters, signal?: AbortSignal): Promise<TaskSummary[]>;
  getTask(id: string, signal?: AbortSignal): Promise<TaskDetail>;
  controlJob(id: string, action: "pause" | "resume" | "stop"): Promise<unknown>;
  retryStep(jobId: string, stepId: string, taskType: TaskType): Promise<unknown>;
  fetchResult?(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob>;
};
type InFlight = { key: string; controller: AbortController; promise: Promise<void> };
type InFlightRef = { current: InFlight | null };

function abortInFlight(ref: InFlightRef, key?: string) {
  const current = ref.current;
  if (!current || (key !== undefined && current.key !== key)) return;
  ref.current = null;
  current.controller.abort();
}

export function TaskCenter({ api, initialTaskId, onSelectTask, onViewResults }: {
  api: TaskCenterApi;
  initialTaskId?: string;
  onSelectTask: (id: string) => void;
  onViewResults: (id: string) => void;
}) {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [selectedId, setSelectedId] = useState(initialTaskId ?? "");
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [type, setType] = useState<TaskType | "all">("all");
  const [status, setStatus] = useState<TaskSummary["status"] | "all">("all");
  const [search, setSearch] = useState("");
  const [lockedJobs, setLockedJobs] = useState<string[]>([]);
  const [actionError, setActionError] = useState<{ jobId: string; message: string } | null>(null);
  const listInFlight = useRef<InFlight | null>(null);
  const detailInFlight = useRef<InFlight | null>(null);
  const mutationLocks = useRef(new Map<string, symbol>());
  const alive = useRef(true);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  useEffect(() => {
    const next = initialTaskId ?? "";
    if (next === selectedIdRef.current) return;
    abortInFlight(detailInFlight);
    selectedIdRef.current = next;
    setSelectedId(next); setDetail(null); setDetailError(false); setActionError(null);
  }, [initialTaskId]);

  const loadTasks = useCallback((force = false) => {
    const key = "all:all:500";
    const current = listInFlight.current;
    if (current) {
      if (!force && current.key === key && !current.controller.signal.aborted) return current.promise;
      abortInFlight(listInFlight);
    }
    if (!force && document.hidden) return Promise.resolve();
    const controller = new AbortController();
    const record: InFlight = { key, controller, promise: Promise.resolve() };
    const request = api.listTasks({ status: "all", type: "all", limit: 500 }, controller.signal).then((next) => {
      if (!controller.signal.aborted && alive.current && listInFlight.current === record) {
        setTasks(next); setListError(false);
      }
    }).catch(() => {
      if (!controller.signal.aborted && alive.current && listInFlight.current === record) setListError(true);
    }).finally(() => {
      const isCurrent = listInFlight.current === record;
      if (isCurrent) listInFlight.current = null;
      if (isCurrent && alive.current) setLoading(false);
    });
    record.promise = request; listInFlight.current = record;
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
        setDetail(next); setDetailError(false);
      }
    }).catch(() => {
      if (!controller.signal.aborted && alive.current && detailInFlight.current === record && selectedIdRef.current === jobId) setDetailError(true);
    }).finally(() => {
      if (detailInFlight.current === record) detailInFlight.current = null;
    });
    record.promise = request; detailInFlight.current = record;
    return request;
  }, [api]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false; abortInFlight(listInFlight); abortInFlight(detailInFlight);
    };
  }, []);

  useEffect(() => {
    void loadTasks(true);
    const timer = window.setInterval(() => { if (!document.hidden) void loadTasks(); }, 10_000);
    const visibility = () => document.hidden ? abortInFlight(listInFlight) : void loadTasks(true);
    document.addEventListener("visibilitychange", visibility);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visibility); abortInFlight(listInFlight); };
  }, [loadTasks]);

  useEffect(() => {
    if (!selectedId) { abortInFlight(detailInFlight); setDetail(null); return; }
    void loadDetailFor(selectedId, true);
    const timer = window.setInterval(() => { if (!document.hidden) void loadDetailFor(selectedId); }, 10_000);
    const visibility = () => document.hidden ? abortInFlight(detailInFlight, selectedId) : void loadDetailFor(selectedId, true);
    document.addEventListener("visibilitychange", visibility);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visibility); abortInFlight(detailInFlight, selectedId); };
  }, [selectedId, loadDetailFor]);

  const visibleTasks = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("zh-CN");
    return tasks.filter((task) => type === "all" || task.taskType === type)
      .filter((task) => status === "all" || task.status === status)
      .filter((task) => !term || task.displayName.toLocaleLowerCase("zh-CN").includes(term) || task.id.toLocaleLowerCase().includes(term));
  }, [tasks, type, status, search]);
  const selectedSummary = tasks.find((task) => task.id === selectedId);

  const select = (id: string) => {
    if (id === selectedIdRef.current) return;
    abortInFlight(detailInFlight);
    selectedIdRef.current = id;
    setSelectedId(id); setDetail(null); setDetailError(false); setActionError(null); onSelectTask(id);
  };
  const runMutation = async (jobId: string, label: string, operation: () => Promise<unknown>) => {
    if (mutationLocks.current.has(jobId)) return;
    const token = Symbol(jobId); mutationLocks.current.set(jobId, token);
    setLockedJobs((current) => current.includes(jobId) ? current : [...current, jobId]); setActionError(null);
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

  return <div className="page-stack task-center">
    <header className="page-heading"><p className="eyebrow">TASKS</p><h1>任务中心</h1><p>查看当前账户所有已提交任务；完成、失败与停止的任务会继续保留。</p></header>
    <section className="task-filters" aria-label="任务筛选">
      <label>任务类型<select aria-label="任务类型" value={type} onChange={(event) => setType(event.target.value as TaskType | "all")}><option value="all">全部类型</option><option value="sofa_pipeline">批量洗图</option><option value="image_generation">提示词生图</option><option value="image_reference_edit">参考图编辑</option></select></label>
      <label>任务状态<select aria-label="任务状态" value={status} onChange={(event) => setStatus(event.target.value as TaskSummary["status"] | "all")}><option value="all">全部状态</option><option value="queued">排队中</option><option value="running">运行中</option><option value="paused">已暂停</option><option value="completed">已完成</option><option value="failed">失败</option><option value="stopped">已停止</option></select></label>
      <label className="task-search">搜索任务<input aria-label="搜索任务" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="名称或任务 ID" /></label>
      <button type="button" className="quiet-action" onClick={() => void loadTasks(true)}>刷新</button>
    </section>
    {listError ? <section className="connection-state compact" role="alert"><h2>连接中断</h2><p>任务列表暂时无法更新，已显示最后一次成功读取的内容。</p><button type="button" onClick={() => void loadTasks(true)}>重试</button></section> : null}
    <div className="task-layout">
      <section className="task-list-panel" aria-label="任务列表">
        {loading ? <p role="status">正在加载任务…</p> : visibleTasks.length === 0 ? <div className="dashboard-empty"><h2>暂无任务</h2><p>调整筛选条件，或前往创作中心提交任务。</p></div> : visibleTasks.map((task) => <button type="button" className="task-row" key={task.id} aria-current={task.id === selectedId ? "true" : undefined} onClick={() => select(task.id)} aria-label={`${task.displayName}，${statusLabel(task.status)}`}>
          <span className={`task-dot task-${task.status}`} /><span className="task-row-copy"><b>{task.displayName}</b><small>{typeLabel(task.taskType)} · {statusLabel(task.status)} · {formatTime(task.updatedAt)}</small><progress max={Math.max(1, task.total)} value={task.succeeded + task.failed} aria-label={`${task.displayName}进度`} /></span><span className="task-row-numbers"><b>{task.succeeded}/{task.total}</b>{task.queuePosition ? <small>队列第 {task.queuePosition} 位</small> : <small>失败 {task.failed}</small>}</span>
        </button>)}
      </section>
      <section className="task-detail-panel" aria-label="任务详情">
        {!selectedId ? <div className="dashboard-empty"><h2>选择一个任务</h2><p>查看步骤状态并执行可用操作。</p></div> : detailError ? <div className="connection-state compact" role="alert"><h2>详情连接中断</h2><button type="button" onClick={() => void loadDetailFor(selectedId, true)}>重试</button></div> : !detail ? <p role="status">正在读取任务详情…</p> : <>
          <header className="task-detail-header"><div><small>{typeLabel(detail.taskType)}</small><h2>{selectedSummary?.displayName ?? detail.displayName}</h2><p>{detail.id}</p></div><span className={`status-pill task-${detail.status}`}>{statusLabel(detail.status)}</span></header>
          {selectedSummary ? <dl className="detail-stats"><div><dt>总计</dt><dd>{selectedSummary.total}</dd></div><div><dt>成功</dt><dd>{selectedSummary.succeeded}</dd></div><div><dt>失败</dt><dd>{selectedSummary.failed}</dd></div><div><dt>处理中</dt><dd>{selectedSummary.pending + selectedSummary.claimed}</dd></div></dl> : null}
          {actionError?.jobId === detail.id ? <p className="task-action-error" role="status" aria-live="polite">{actionError.message}</p> : null}
          <div className="task-live-layout">
            {api.fetchResult ? <TaskResultGallery api={api as TaskCenterApi & { fetchResult(jobId: string, stepId: string, signal?: AbortSignal): Promise<Blob> }} jobId={detail.id} steps={detail.steps} /> : <section className="task-result-gallery"><div className="task-result-stage"><div className="task-gallery-state"><b>成功结果会在这里自动出现</b><span>当前任务仍在排队或生成中。</span></div></div></section>}
            <aside className="task-activity-panel" aria-label="任务动态">
              <div className="task-controls">{["queued", "running"].includes(detail.status) ? <button type="button" disabled={mutationBusy} onClick={() => control("pause")}>暂停</button> : null}{detail.status === "paused" ? <button type="button" disabled={mutationBusy} onClick={() => control("resume")}>继续</button> : null}{["queued", "running", "paused"].includes(detail.status) ? <button type="button" className="danger-action" disabled={mutationBusy} onClick={() => control("stop")}>停止</button> : null}{selectedSummary && selectedSummary.succeeded > 0 ? <button type="button" onClick={() => onViewResults(detail.id)}>查看全部结果</button> : null}</div>
              <section className="step-list" aria-label="处理步骤"><h3>任务动态</h3>{detail.steps.length === 0 ? <p>暂无步骤详情</p> : detail.steps.map((step) => <article key={step.id}><span className={`task-dot task-${step.status}`} /><span><b>{step.outputName}</b><small>{step.kind} · {step.status}{step.error ? ` · ${step.error}` : ""}</small></span>{step.status === "failed" ? <button type="button" aria-label={`重试 ${step.outputName}`} disabled={mutationBusy} onClick={() => retry(step.id)}>重试</button> : null}</article>)}</section>
              <p className="task-retention-note"><b>到期彻底删除</b><span>结果保留 24 小时，随后删除图片、任务、日志和关联信息。</span></p>
            </aside>
          </div>
        </>}
      </section>
    </div>
  </div>;
}

function mutationError(label: string, error: unknown) {
  if (error instanceof WorkbenchApiError) return `${label}失败：${error.message}`;
  return `${label}失败，请稍后重试`;
}
const formatTime = (value: string) => new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
