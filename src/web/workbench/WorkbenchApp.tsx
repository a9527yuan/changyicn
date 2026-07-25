import { useEffect, useMemo, useState } from "react";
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

const navItems: ReadonlyArray<{ page: NavPage; label: string; glyph: string }> = [
  { page: "home", label: "首页", glyph: "⌂" }, { page: "create", label: "创作中心", glyph: "✦" },
  { page: "tasks", label: "任务中心", glyph: "≡" }, { page: "results", label: "结果库", glyph: "▧" },
  { page: "settings", label: "设置", glyph: "⚙" },
];
const pageCopy: Record<NavPage, { label: string; note: string }> = {
  home: { label: "首页", note: "集中进入图像创作与任务工作区" }, create: { label: "创作中心", note: "批量处理与提示词创作统一管理" },
  tasks: { label: "任务中心", note: "查看已提交任务的处理进度" }, results: { label: "结果库", note: "管理生成完成的图像结果" },
  settings: { label: "设置", note: "配置工作台偏好与服务选项" },
};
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
  const currentCopy = useMemo(() => pageCopy[route.page], [route.page]);
  useEffect(() => {
    if (window.location.hash && routeFromHash().page === "home" && window.location.hash !== "#/home") window.history.replaceState({}, "", "/");
    const syncHash = () => setRoute(routeFromHash()); window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);
  const commitRoute = (next: Route) => {
    setRoute(next);
    const suffix = next.page === "tasks" && next.taskId ? `tasks/${encodeURIComponent(next.taskId)}` : next.page === "results" && next.resultJobId ? `results/${encodeURIComponent(next.resultJobId)}` : next.page === "create" && next.createMode ? `create/${next.createMode}` : next.page;
    window.history.replaceState({}, "", next.page === "home" ? "/" : `/#/${suffix}`);
  };
  const goTo = (page: NavPage) => commitRoute({ page });

  return <div className="workbench-shell">
    <aside className="workbench-sidebar"><div className="sidebar-brand"><span className="brand-mark" aria-hidden="true">CY</span><div><strong>畅易图像</strong><small>CREATIVE WORKBENCH</small></div></div>
      <nav className="primary-nav" aria-label="主导航">{navItems.map((item) => <button key={item.page} type="button" aria-current={route.page === item.page ? "page" : undefined} onClick={() => goTo(item.page)}><span className="nav-glyph" aria-hidden="true">{item.glyph}</span><span>{item.label}</span></button>)}</nav>
      <div className="sidebar-caption"><span>CHANGYI</span><small>IMAGE OPERATIONS</small></div>
    </aside>
    <section className="workbench-frame"><header className="workbench-topbar"><div><strong>{currentCopy.label}</strong><p>{currentCopy.note}</p></div><button className="quiet-action" type="button" onClick={() => void logout()}>退出登录</button></header>
      <main className="workbench-main" tabIndex={-1}><PageContent route={route} api={api} goCreate={(createMode) => commitRoute({ page: "create", createMode })} goTask={(taskId) => commitRoute({ page: "tasks", taskId })} goResults={(resultJobId) => commitRoute({ page: "results", resultJobId })} /></main>
    </section>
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
function PageHeading({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) { return <header className="page-heading"><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p>{description}</p></header>; }
function EmptyPage({ eyebrow, title, emptyTitle, note }: { eyebrow: string; title: string; emptyTitle: string; note: string }) { return <div className="page-stack"><PageHeading eyebrow={eyebrow} title={title} description={pageCopy[title === "结果库" ? "results" : "settings"].note} /><section className="empty-panel"><span className="empty-symbol" aria-hidden="true">◇</span><h2>{emptyTitle}</h2><p>{note}</p></section></div>; }
