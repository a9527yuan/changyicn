import { useEffect, useState } from "react";
import { WorkbenchApi } from "../lib/workbench-api";
import { AuthProvider, useAuth } from "./AuthProvider";
import { DashboardPage } from "./DashboardPage";
import { GenerateStudio } from "./GenerateStudio";
import { ResultLibrary } from "./ResultLibrary";
import { SettingsPage } from "./SettingsPage";
import { TaskCenter } from "./TaskCenter";
import { WashStudio } from "./WashStudio";
import { createDraftStore } from "./draft-store";
import type { CreateMode, NavPage } from "./types";

type NavItem = { page: NavPage; label: string; createMode?: CreateMode };
const navItems: ReadonlyArray<NavItem> = [
  { page: "home", label: "首页" },
  { page: "create", label: "批量洗图", createMode: "batch" },
  { page: "create", label: "提示词生图", createMode: "generate" },
  { page: "tasks", label: "任务中心" },
  { page: "results", label: "结果库" },
  { page: "settings", label: "设置" },
];
const legalPages = new Set<NavPage>(navItems.map(({ page }) => page));
const localDraftStore = createDraftStore();
type Route = { page: NavPage; taskId?: string; resultJobId?: string; createMode?: CreateMode };

function routeFromHash(): Route {
  const parts = window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const page = parts[0] as NavPage;
  if (!legalPages.has(page)) return { page: "home" };
  if (page === "tasks" && parts[1]) {
    try { return { page, taskId: decodeURIComponent(parts[1]) }; } catch { return { page: "tasks" }; }
  }
  if (page === "results" && parts[1]) {
    try { return { page, resultJobId: decodeURIComponent(parts[1]) }; } catch { return { page: "results" }; }
  }
  if (page === "create" && ["batch", "generate", "prompt", "reference"].includes(parts[1])) return { page, createMode: parts[1] as CreateMode };
  return { page };
}

export function WorkbenchApp() {
  if (window.location.pathname === "/live" || window.location.pathname.startsWith("/live/")) window.history.replaceState({}, "", "/");
  const [api] = useState(() => new WorkbenchApi());
  return <AuthProvider api={api}><WorkbenchShell api={api} /></AuthProvider>;
}

function WorkbenchShell({ api }: { api: WorkbenchApi }) {
  const { logout } = useAuth();
  const [route, setRoute] = useState<Route>(() => routeFromHash());
  const [batchComposerOpen, setBatchComposerOpen] = useState(false);

  useEffect(() => {
    if (window.location.hash && routeFromHash().page === "home" && window.location.hash !== "#/home") window.history.replaceState({}, "", "/");
    const syncHash = () => setRoute(routeFromHash());
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  useEffect(() => {
    if (!batchComposerOpen) return;
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setBatchComposerOpen(false); };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [batchComposerOpen]);

  const commitRoute = (next: Route) => {
    setRoute(next);
    const suffix = next.page === "tasks" && next.taskId ? `tasks/${encodeURIComponent(next.taskId)}` : next.page === "results" && next.resultJobId ? `results/${encodeURIComponent(next.resultJobId)}` : next.page === "create" && next.createMode ? `create/${next.createMode}` : next.page;
    window.history.replaceState({}, "", next.page === "home" ? "/" : `/#/${suffix}`);
  };
  const goTo = (item: NavItem) => commitRoute(item.page === "create" ? { page: "create", createMode: item.createMode ?? "batch" } : { page: item.page });
  const isActive = (item: NavItem) => item.page === route.page && (item.page !== "create" || (route.createMode ?? "batch") === item.createMode);
  const openTask = (taskId: string) => commitRoute({ page: "tasks", taskId });

  return <div className="workbench-shell">
    <header className="v2-appbar">
      <nav className="primary-nav" aria-label="主导航">
        {navItems.map((item) => <button key={`${item.page}:${item.createMode ?? "main"}`} type="button" aria-current={isActive(item) ? "page" : undefined} onClick={() => goTo(item)}>{item.label}</button>)}
      </nav>
      <div className="appbar-actions">
        <button className="continue-upload" type="button" onClick={() => setBatchComposerOpen(true)}>继续上传下一批</button>
        <button className="quiet-action" type="button" onClick={() => void logout()}>退出登录</button>
      </div>
    </header>
    <section className="workbench-frame">
      <main className="workbench-main" tabIndex={-1}>
        <PageContent route={route} api={api} goCreate={(createMode) => commitRoute({ page: "create", createMode })} goTask={openTask} goResults={(resultJobId) => commitRoute({ page: "results", resultJobId })} />
      </main>
    </section>
    {batchComposerOpen ? <div className="batch-composer-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setBatchComposerOpen(false); }}>
      <section className="batch-composer-dialog" role="dialog" aria-modal="true" aria-labelledby="next-batch-title">
        <header className="batch-composer-header"><div><h2 id="next-batch-title">继续上传下一批</h2><p>当前任务继续在后台运行，已有结果不会消失。</p></div><button type="button" aria-label="关闭继续上传" onClick={() => setBatchComposerOpen(false)}>×</button></header>
        <div className="batch-composer-message">拖入新的主产品图和场景图。我会先整理预检清单，只有再次确认后才创建独立的新任务。</div>
        <div className="batch-composer-body"><WashStudio api={api} draftStore={localDraftStore} onOpenTask={(id) => { setBatchComposerOpen(false); openTask(id); }} /></div>
      </section>
    </div> : null}
  </div>;
}

function PageContent({ route, api, goCreate, goTask, goResults }: { route: Route; api: WorkbenchApi; goCreate: (mode: CreateMode) => void; goTask: (id: string) => void; goResults: (id: string) => void }) {
  if (route.page === "home") return <DashboardPage api={api} onCreate={goCreate} onOpenTask={goTask} />;
  if (route.page === "tasks") return <TaskCenter api={api} initialTaskId={route.taskId} onSelectTask={goTask} onViewResults={goResults} />;
  if (route.page === "create") return <CreationCenter mode={route.createMode ?? "batch"} api={api} onSelect={goCreate} onOpenTask={goTask} />;
  if (route.page === "results") return <ResultLibrary api={api} selectedJobId={route.resultJobId} />;
  return <SettingsPage api={api} draftStore={localDraftStore} />;
}

function CreationCenter({ mode, api, onSelect, onOpenTask }: { mode: CreateMode; api: WorkbenchApi; onSelect: (mode: CreateMode) => void; onOpenTask: (id: string) => void }) {
  const promptSelected = mode === "generate" || mode === "prompt" || mode === "reference";
  return <div className="page-stack creation-center">
    <PageHeading eyebrow="CREATE" title="创作中心" description="批量场景处理与提示词创作共用真实任务队列。" />
    <nav className="creation-tabs" aria-label="创作子导航">
      <button type="button" aria-label="批量洗图" aria-current={mode === "batch" ? "page" : undefined} onClick={() => onSelect("batch")}><span>批量洗图</span><small>SCENE BATCH</small></button>
      <button type="button" aria-label="提示词创作" aria-current={promptSelected ? "page" : undefined} onClick={() => onSelect("generate")}><span>提示词创作</span><small>提示词生图</small></button>
    </nav>
    {mode === "batch" ? <WashStudio api={api} onOpenTask={onOpenTask} /> : <GenerateStudio api={api} />}
  </div>;
}

function PageHeading({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return <header className="page-heading"><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p>{description}</p></header>;
}