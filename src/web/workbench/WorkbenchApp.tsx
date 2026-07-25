import { useEffect, useMemo, useState } from "react";
import { AuthProvider, useAuth } from "./AuthProvider";
import type { NavPage } from "./types";

const navItems: ReadonlyArray<{ page: NavPage; label: string; glyph: string }> = [
  { page: "home", label: "首页", glyph: "⌂" },
  { page: "create", label: "创作中心", glyph: "✦" },
  { page: "tasks", label: "任务中心", glyph: "≡" },
  { page: "results", label: "结果库", glyph: "▧" },
  { page: "settings", label: "设置", glyph: "⚙" },
];

const pageCopy: Record<NavPage, { label: string; note: string }> = {
  home: { label: "首页", note: "集中进入图像创作与任务工作区" },
  create: { label: "创作中心", note: "批量处理与提示词创作统一管理" },
  tasks: { label: "任务中心", note: "查看已提交任务的处理进度" },
  results: { label: "结果库", note: "管理生成完成的图像结果" },
  settings: { label: "设置", note: "配置工作台偏好与服务选项" },
};

const legalPages = new Set<NavPage>(navItems.map(({ page }) => page));

function pageFromHash(): NavPage {
  const candidate = window.location.hash.replace(/^#\/?/, "") as NavPage;
  return legalPages.has(candidate) ? candidate : "home";
}

export function WorkbenchApp() {
  if (window.location.pathname === "/live" || window.location.pathname.startsWith("/live/")) {
    window.history.replaceState({}, "", "/");
  }

  return (
    <AuthProvider>
      <WorkbenchShell />
    </AuthProvider>
  );
}

function WorkbenchShell() {
  const { logout } = useAuth();
  const [page, setPage] = useState<NavPage>(() => pageFromHash());
  const currentCopy = useMemo(() => pageCopy[page], [page]);

  useEffect(() => {
    if (window.location.hash && pageFromHash() === "home" && window.location.hash !== "#/home") {
      window.history.replaceState({}, "", "/");
    }
    const syncHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  const goTo = (nextPage: NavPage) => {
    setPage(nextPage);
    const nextUrl = nextPage === "home" ? "/" : `/#/${nextPage}`;
    window.history.replaceState({}, "", nextUrl);
  };

  return (
    <div className="workbench-shell">
      <aside className="workbench-sidebar">
        <div className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true">CY</span>
          <div>
            <strong>畅易图像</strong>
            <small>CREATIVE WORKBENCH</small>
          </div>
        </div>
        <nav className="primary-nav" aria-label="主导航">
          {navItems.map((item) => (
            <button
              key={item.page}
              type="button"
              aria-current={page === item.page ? "page" : undefined}
              onClick={() => goTo(item.page)}
            >
              <span className="nav-glyph" aria-hidden="true">{item.glyph}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-caption">
          <span>CHANGYI</span>
          <small>IMAGE OPERATIONS</small>
        </div>
      </aside>

      <section className="workbench-frame">
        <header className="workbench-topbar">
          <div>
            <strong>{currentCopy.label}</strong>
            <p>{currentCopy.note}</p>
          </div>
          <button className="quiet-action" type="button" onClick={() => void logout()}>
            退出登录
          </button>
        </header>
        <main className="workbench-main" tabIndex={-1}>
          <PageContent page={page} goTo={goTo} />
        </main>
      </section>
    </div>
  );
}

function PageContent({ page, goTo }: { page: NavPage; goTo: (page: NavPage) => void }) {
  if (page === "home") {
    return (
      <div className="page-stack">
        <section className="welcome-panel">
          <div>
            <p className="eyebrow">CHANGYI · IMAGE OPERATIONS</p>
            <h1>工作台总览</h1>
            <p className="lead">从清晰、统一的入口进入图像创作流程。真实任务和结果将在相应模块接入后显示。</p>
          </div>
          <span className="welcome-orbit" aria-hidden="true" />
        </section>
        <section className="entry-grid" aria-label="工作区入口">
          <button className="entry-card entry-card-batch" type="button" onClick={() => goTo("create")}>
            <span className="entry-index">01</span>
            <small>SCENE BATCH</small>
            <strong>批量洗图</strong>
            <p>批量场景处理入口正在接入。</p>
            <span className="entry-link">进入创作中心 →</span>
          </button>
          <button className="entry-card entry-card-generate" type="button" onClick={() => goTo("create")}>
            <span className="entry-index">02</span>
            <small>PROMPT GENERATION</small>
            <strong>提示词生图</strong>
            <p>提示词图像创作入口正在接入。</p>
            <span className="entry-link">进入创作中心 →</span>
          </button>
          <button className="entry-card entry-card-neutral" type="button" onClick={() => goTo("tasks")}>
            <span className="entry-index">03</span>
            <small>PROCESS CENTER</small>
            <strong>任务中心</strong>
            <p>提交后可在此查看真实处理进度。</p>
            <span className="entry-link">查看任务中心 →</span>
          </button>
        </section>
      </div>
    );
  }

  if (page === "create") {
    return (
      <div className="page-stack">
        <PageHeading eyebrow="CREATE" title="创作中心" description="选择业务入口。功能接入后，任务会提交到统一处理队列。" />
        <section className="creation-grid" aria-label="创作类型">
          <article className="creation-card creation-batch">
            <span className="creation-accent" aria-hidden="true" />
            <small>SCENE BATCH</small>
            <h2>批量洗图</h2>
            <p>用于主产品与多场景的批量图像处理。</p>
            <span className="status-label">正在接入</span>
          </article>
          <article className="creation-card creation-generate">
            <span className="creation-accent" aria-hidden="true" />
            <small>PROMPT GENERATION</small>
            <h2>提示词生图</h2>
            <p>用于提示词与参考图驱动的图像创作。</p>
            <span className="status-label">正在接入</span>
          </article>
        </section>
      </div>
    );
  }

  if (page === "tasks") {
    return <EmptyPage eyebrow="TASKS" title="任务中心" emptyTitle="暂无任务" note="创建真实任务后，处理进度会显示在这里。" />;
  }
  if (page === "results") {
    return <EmptyPage eyebrow="RESULTS" title="结果库" emptyTitle="暂无结果" note="任务完成后，图像结果会显示在这里。" />;
  }
  return <EmptyPage eyebrow="SETTINGS" title="设置" emptyTitle="设置正在接入" note="工作台配置项将在后续版本开放。" />;
}

function PageHeading({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return (
    <header className="page-heading">
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      <p>{description}</p>
    </header>
  );
}

function EmptyPage({ eyebrow, title, emptyTitle, note }: { eyebrow: string; title: string; emptyTitle: string; note: string }) {
  return (
    <div className="page-stack">
      <PageHeading eyebrow={eyebrow} title={title} description={pageCopy[title === "任务中心" ? "tasks" : title === "结果库" ? "results" : "settings"].note} />
      <section className="empty-panel">
        <span className="empty-symbol" aria-hidden="true">◇</span>
        <h2>{emptyTitle}</h2>
        <p>{note}</p>
      </section>
    </div>
  );
}
