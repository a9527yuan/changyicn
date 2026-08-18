import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CreateMode, TaskListFilters, TaskSummary } from "./types";

type DashboardApi = { listTasks(filters: TaskListFilters, signal?: AbortSignal): Promise<TaskSummary[]> };

export function DashboardPage({ api, now, onCreate, onOpenTask }: {
  api: DashboardApi;
  now?: () => number;
  onCreate: (mode: CreateMode) => void;
  onOpenTask: (id: string) => void;
}) {
  const [tasks, setTasks] = useState<TaskSummary[] | null>(null);
  const [error, setError] = useState(false);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controller.current?.abort();
    const nextController = new AbortController();
    controller.current = nextController;
    setError(false);
    try {
      const next = await api.listTasks({ status: "all", type: "all", limit: 200 }, nextController.signal);
      if (!nextController.signal.aborted) setTasks(next);
    } catch {
      if (!nextController.signal.aborted) { setError(true); setTasks(null); }
    }
  }, [api]);

  useEffect(() => { void load(); return () => controller.current?.abort(); }, [load]);

  const stats = useMemo(() => {
    const today = new Date((now ?? Date.now)()).toDateString();
    const rows = tasks ?? [];
    return {
      running: rows.filter((task) => task.status === "running").length,
      queued: rows.filter((task) => task.status === "queued").length,
      completedToday: rows.filter((task) => task.status === "completed" && new Date(task.updatedAt).toDateString() === today).length,
      failed: rows.filter((task) => task.status === "failed" || task.failed > 0).length,
    };
  }, [tasks, now]);

  if (error) return <section className="connection-state" role="alert"><h1>连接中断</h1><p>暂时无法读取真实任务，请检查网络后重试。</p><button type="button" onClick={() => void load()}>重试</button></section>;
  if (!tasks) return <section className="loading-state" role="status">正在读取任务…</section>;

  return <div className="page-stack dashboard-page">
    <section className="welcome-panel dashboard-hero">
      <div><p className="eyebrow">LIVE IMAGE OPERATIONS</p><h1>工作台总览</h1><p className="lead">从真实任务状态继续工作，所有数字均来自当前账户的处理队列。</p></div>
      <span className="welcome-orbit" aria-hidden="true" />
    </section>
    <section className="dashboard-stats" aria-label="任务概览">
      <article><span>运行中</span><strong>{stats.running}</strong></article>
      <article><span>排队中</span><strong>{stats.queued}</strong></article>
      <article><span>今日完成</span><strong>{stats.completedToday}</strong></article>
      <article><span>失败</span><strong>{stats.failed}</strong></article>
    </section>
    <section className="dashboard-columns">
      <div className="quick-panel"><header><p className="eyebrow">CREATE</p><h2>快捷创作</h2></header><div className="quick-actions">
        <button type="button" onClick={() => onCreate("batch")}><small>SCENE BATCH</small><b>批量洗图</b><span>处理多场景产品图 →</span></button>
        <button type="button" onClick={() => onCreate("generate")}><small>PROMPT</small><b>提示词生图</b><span>从描述开始创作 →</span></button>
        <button type="button" onClick={() => onCreate("reference")}><small>REFERENCE</small><b>参考图编辑</b><span>沿用图像结构编辑 →</span></button>
      </div></div>
      <section className="recent-panel"><header><div><p className="eyebrow">RECENT</p><h2>最近任务</h2></div></header>
        {tasks.length === 0 ? <div className="dashboard-empty"><h3>还没有任务</h3><p>从左侧快捷入口创建首个真实任务。</p></div> : <div className="recent-list">{tasks.slice(0, 6).map((task) => <button type="button" key={task.id} onClick={() => onOpenTask(task.id)} aria-label={`${task.displayName}，${statusLabel(task.status)}`}><span className={`task-dot task-${task.status}`} /><span><b>{task.displayName}</b><small>{typeLabel(task.taskType)} · {statusLabel(task.status)}</small></span><strong>{task.succeeded}/{task.total}</strong></button>)}</div>}
      </section>
    </section>
  </div>;
}

export const typeLabel = (type: TaskSummary["taskType"]) => type === "sofa_pipeline" ? "批量洗图" : type === "watermark_removal" ? "自动去水印" : type === "image_reference_edit" ? "参考图编辑" : "提示词生图";
export const statusLabel = (status: TaskSummary["status"]) => ({ draft: "待提交", queued: "排队中", running: "运行中", paused: "已暂停", stopped: "已停止", completed: "已完成", failed: "失败" })[status];
