import { useEffect, useState } from "react";
import "./ui-refresh.css";
import { WorkbenchApi } from "../lib/workbench-api";
import { AuthProvider, useAuth } from "./AuthProvider";
import { InfiniteCanvasPage } from "./InfiniteCanvasPage";
import { TaskCenter } from "./TaskCenter";
import { UploadWorkspace } from "./UploadWorkspace";
import type { NavPage } from "./types";

export type WorkbenchRoute = {
  page: NavPage;
  taskId?: string;
};

function decoded(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export function routeFromHash(hash = window.location.hash): WorkbenchRoute {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [section, rawValue] = parts;

  if (section === "results" || section === "tasks") {
    return { page: "results", ...(decoded(rawValue) ? { taskId: decoded(rawValue) } : {}) };
  }
  if (section === "upload") return { page: "upload" };
  if (section === "infinite-canvas") return { page: "infinite-canvas" };
  if (section === "create") return { page: "upload" };
  return { page: "upload" };
}

function routeHash(route: WorkbenchRoute): string {
  if (route.page === "results") {
    return route.taskId ? `#/results/${encodeURIComponent(route.taskId)}` : "#/results";
  }
  if (route.page === "infinite-canvas") return "#/infinite-canvas";
  return "#/upload";
}

export function WorkbenchApp() {
  if (window.location.pathname === "/live" || window.location.pathname.startsWith("/live/")) {
    window.history.replaceState({}, "", "/#/upload");
  }
  const [api] = useState(() => new WorkbenchApi());
  return <AuthProvider api={api}><WorkbenchShell api={api} /></AuthProvider>;
}

function WorkbenchShell({ api }: { api: WorkbenchApi }) {
  const { session, logout } = useAuth();
  const canOpenCanvas = session?.kind === "admin";
  const [theme, setTheme] = useState<"light" | "dark">(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const [route, setRoute] = useState<WorkbenchRoute>(() => {
    const initialRoute = routeFromHash();
    return !canOpenCanvas && initialRoute.page === "infinite-canvas"
      ? { page: "upload" }
      : initialRoute;
  });

  const commitRoute = (next: WorkbenchRoute) => {
    const allowedRoute: WorkbenchRoute = !canOpenCanvas && next.page === "infinite-canvas"
      ? { page: "upload" }
      : next;
    setRoute(allowedRoute);
    window.history.replaceState({}, "", `/${routeHash(allowedRoute)}`);
  };

  useEffect(() => {
    const currentRoute = routeFromHash();
    const canonical = routeHash(!canOpenCanvas && currentRoute.page === "infinite-canvas"
      ? { page: "upload" }
      : currentRoute);
    if (window.location.hash !== canonical) window.history.replaceState({}, "", `/${canonical}`);
    const syncHash = () => commitRoute(routeFromHash());
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const openTask = (taskId: string) => commitRoute({ page: "results", taskId });
  const canvasUrl = import.meta.env.VITE_INFINITE_CANVAS_URL || "https://canvas.changyicn.com/";

  return <div className={`workbench-shell two-page-shell${route.page === "infinite-canvas" ? " canvas-route" : ""}`}>
    <header className="v2-appbar compact-appbar">
      <div className="refresh-brand" aria-label="CHANGYI Visual Lab">
        <strong>CHANGYI</strong>
        <small>VISUAL LAB</small>
      </div>
      <nav className="primary-nav two-tab-nav" aria-label="主导航">
        <button type="button" aria-current={route.page === "upload" ? "page" : undefined} onClick={() => commitRoute({ page: "upload" })}>上传</button>
        <button type="button" aria-current={route.page === "results" ? "page" : undefined} onClick={() => commitRoute({ page: "results" })}>结果</button>
        {canOpenCanvas && <button type="button" aria-current={route.page === "infinite-canvas" ? "page" : undefined} onClick={() => commitRoute({ page: "infinite-canvas" })}>无限画布</button>}
      </nav>
      <div className="refresh-app-actions">
        <button className="theme-action" type="button" aria-label={theme === "dark" ? "切换到浅色模式" : "切换到暗黑模式"} title={theme === "dark" ? "切换到浅色模式" : "切换到暗黑模式"} onClick={() => setTheme((value) => value === "dark" ? "light" : "dark")}>{theme === "dark" ? "☀" : "☾"}</button>
        <button className="quiet-action" type="button" onClick={() => void logout()}>退出登录</button>
      </div>
    </header>
    <section className="workbench-frame">
      <main className="workbench-main" tabIndex={-1}>
        {route.page === "upload"
          ? <UploadWorkspace api={api} onOpenTask={openTask} />
          : route.page === "results"
            ? <TaskCenter api={api} initialTaskId={route.taskId} onSelectTask={openTask} onViewResults={openTask} />
            : <InfiniteCanvasPage src={canvasUrl} api={api} />}
      </main>
    </section>
  </div>;
}


