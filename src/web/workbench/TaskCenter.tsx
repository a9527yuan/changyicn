import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { statusLabel, typeLabel } from "./DashboardPage";
import type { TaskDetail, TaskListFilters, TaskSummary, TaskType } from "./types";

type TaskCenterApi = {
  listTasks(filters: TaskListFilters, signal?: AbortSignal): Promise<TaskSummary[]>;
  getTask(id: string, signal?: AbortSignal): Promise<TaskDetail>;
  controlJob(id: string, action: "pause" | "resume" | "stop"): Promise<unknown>;
  retryStep(jobId: string, stepId: string, taskType: TaskType): Promise<unknown>;
};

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
  const [busy, setBusy] = useState<string[]>([]);
  const listInFlight = useRef<Promise<void> | null>(null);
  const detailInFlight = useRef<Promise<void> | null>(null);
  const listController = useRef<AbortController | null>(null);
  const detailController = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const busyKeys = useRef(new Set<string>());

  useEffect(() => setSelectedId(initialTaskId ?? ""), [initialTaskId]);

  const loadTasks = useCallback((force = false) => {
    if ((!force && document.hidden) || listInFlight.current) return listInFlight.current ?? Promise.resolve();
    const controller = new AbortController(); listController.current = controller;
    let request: Promise<void>;
    request = api.listTasks({ status: "all", type: "all", limit: 200 }, controller.signal).then((next) => {
      if (!controller.signal.aborted && mounted.current) { setTasks(next); setListError(false); }
    }).catch(() => {
      if (!controller.signal.aborted && mounted.current) setListError(true);
    }).finally(() => {
      if (listInFlight.current === request) listInFlight.current = null;
      if (mounted.current) setLoading(false);
    });
    listInFlight.current = request;
    return request;
  }, [api]);

  const loadDetail = useCallback((force = false) => {
    if (!selectedId || (!force && document.hidden) || detailInFlight.current) return detailInFlight.current ?? Promise.resolve();
    const controller = new AbortController(); detailController.current = controller;
    let request: Promise<void>;
    request = api.getTask(selectedId, controller.signal).then((next) => {
      if (!controller.signal.aborted && mounted.current) { setDetail(next); setDetailError(false); }
    }).catch(() => {
      if (!controller.signal.aborted && mounted.current) setDetailError(true);
    }).finally(() => { if (detailInFlight.current === request) detailInFlight.current = null; });
    detailInFlight.current = request;
    return request;
  }, [api, selectedId]);

  useEffect(() => {
    mounted.current = true;
    void loadTasks(true); void loadDetail(true);
    const timer = window.setInterval(() => { if (!document.hidden) { void loadTasks(); void loadDetail(); } }, 10_000);
    const visibility = () => { if (!document.hidden) { void loadTasks(true); void loadDetail(true); } };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      mounted.current = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", visibility);
      listController.current?.abort(); detailController.current?.abort();
    };
  }, [loadTasks, loadDetail]);

  const visibleTasks = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("zh-CN");
    return tasks.filter((task) => type === "all" || task.taskType === type)
      .filter((task) => status === "all" || task.status === status)
      .filter((task) => !term || task.displayName.toLocaleLowerCase("zh-CN").includes(term) || task.id.toLocaleLowerCase().includes(term));
  }, [tasks, type, status, search]);
  const selectedSummary = tasks.find((task) => task.id === selectedId);

  const select = (id: string) => { setSelectedId(id); setDetail(null); setDetailError(false); onSelectTask(id); };
  const run = async (key: string, operation: () => Promise<unknown>) => {
    if (busyKeys.current.has(key)) return;
    busyKeys.current.add(key); setBusy((current) => [...current, key]);
    try { await operation(); await Promise.all([loadTasks(true), loadDetail(true)]); }
    finally { busyKeys.current.delete(key); if (mounted.current) setBusy((current) => current.filter((item) => item !== key)); }
  };
  const control = (action: "pause" | "resume" | "stop") => selectedId && run(`control:${action}`, () => api.controlJob(selectedId, action));
  const retry = (stepId: string) => detail && run(`retry:${stepId}`, () => api.retryStep(detail.id, stepId, detail.taskType));

  return <div className="page-stack task-center">
    <header className="page-heading"><p className="eyebrow">TASKS</p><h1>任务中心</h1><p>查看当前账户所有已提交任务；完成、失败与停止的任务会继续保留。</p></header>
    <section className="task-filters" aria-label="任务筛选">
      <label>任务类型<select aria-label="任务类型" value={type} onChange={(event) => setType(event.target.value as TaskType | "all")}><option value="all">全部类型</option><option value="sofa_pipeline">批量洗图</option><option value="image_generation">提示词生图</option><option value="image_reference_edit">参考图编辑</option></select></label>
      <label>任务状态<select aria-label="任务状态" value={status} onChange={(event) => setStatus(event.target.value as TaskSummary["status"] | "all")}><option value="all">全部状态</option><option value="queued">排队中</option><option value="running">运行中</option><option value="paused">已暂停</option><option value="completed">已完成</option><option value="failed">失败</option><option value="stopped">已停止</option></select></label>
      <label className="task-search">搜索任务<input aria-label="搜索任务" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="名称或任务 ID" /></label>
      <button type="button" className="quiet-action" disabled={!!listInFlight.current} onClick={() => void loadTasks(true)}>刷新</button>
    </section>
    {listError ? <section className="connection-state compact" role="alert"><h2>连接中断</h2><p>任务列表暂时无法更新，已显示最后一次成功读取的内容。</p><button type="button" onClick={() => void loadTasks(true)}>重试</button></section> : null}
    <div className="task-layout">
      <section className="task-list-panel" aria-label="任务列表">
        {loading ? <p role="status">正在加载任务…</p> : visibleTasks.length === 0 ? <div className="dashboard-empty"><h2>暂无任务</h2><p>调整筛选条件，或前往创作中心提交任务。</p></div> : visibleTasks.map((task) => <button type="button" className="task-row" key={task.id} aria-current={task.id === selectedId ? "true" : undefined} onClick={() => select(task.id)} aria-label={`${task.displayName}，${statusLabel(task.status)}`}>
          <span className={`task-dot task-${task.status}`} /><span className="task-row-copy"><b>{task.displayName}</b><small>{typeLabel(task.taskType)} · {statusLabel(task.status)} · {formatTime(task.updatedAt)}</small><progress max={Math.max(1, task.total)} value={task.succeeded + task.failed} aria-label={`${task.displayName}进度`} /></span><span className="task-row-numbers"><b>{task.succeeded}/{task.total}</b>{task.queuePosition ? <small>队列第 {task.queuePosition} 位</small> : <small>失败 {task.failed}</small>}</span>
        </button>)}
      </section>
      <section className="task-detail-panel" aria-label="任务详情">
        {!selectedId ? <div className="dashboard-empty"><h2>选择一个任务</h2><p>查看步骤状态并执行可用操作。</p></div> : detailError ? <div className="connection-state compact" role="alert"><h2>详情连接中断</h2><button type="button" onClick={() => void loadDetail(true)}>重试</button></div> : !detail ? <p role="status">正在读取任务详情…</p> : <>
          <header><div><small>{typeLabel(detail.taskType)}</small><h2>{selectedSummary?.displayName ?? detail.displayName}</h2><p>{detail.id}</p></div><span className={`status-pill task-${detail.status}`}>{statusLabel(detail.status)}</span></header>
          {selectedSummary ? <dl className="detail-stats"><div><dt>总计</dt><dd>{selectedSummary.total}</dd></div><div><dt>成功</dt><dd>{selectedSummary.succeeded}</dd></div><div><dt>失败</dt><dd>{selectedSummary.failed}</dd></div><div><dt>处理中</dt><dd>{selectedSummary.pending + selectedSummary.claimed}</dd></div></dl> : null}
          <div className="task-controls">{["queued", "running"].includes(detail.status) ? <button type="button" disabled={busy.includes("control:pause")} onClick={() => void control("pause")}>暂停</button> : null}{detail.status === "paused" ? <button type="button" disabled={busy.includes("control:resume")} onClick={() => void control("resume")}>继续</button> : null}{["queued", "running", "paused"].includes(detail.status) ? <button type="button" className="danger-action" disabled={busy.includes("control:stop")} onClick={() => void control("stop")}>停止</button> : null}{selectedSummary && selectedSummary.succeeded > 0 ? <button type="button" onClick={() => onViewResults(detail.id)}>查看结果</button> : null}</div>
          <section className="step-list" aria-label="处理步骤"><h3>处理步骤</h3>{detail.steps.length === 0 ? <p>暂无步骤详情</p> : detail.steps.map((step) => <article key={step.id}><span className={`task-dot task-${step.status}`} /><span><b>{step.outputName}</b><small>{step.kind} · {step.status}{step.error ? ` · ${step.error}` : ""}</small></span>{step.status === "failed" ? <button type="button" aria-label={`重试 ${step.outputName}`} disabled={busy.includes(`retry:${step.id}`)} onClick={() => void retry(step.id)}>重试</button> : null}</article>)}</section>
        </>}
      </section>
    </div>
  </div>;
}

const formatTime = (value: string) => new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
