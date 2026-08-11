import { useEffect, useState } from "react";
import { WorkbenchApi } from "../lib/workbench-api";
import { AuthProvider, useAuth } from "./AuthProvider";
import { InfiniteCanvasPage } from "./InfiniteCanvasPage";
import { TaskCenter } from "./TaskCenter";
import { UploadWorkspace } from "./UploadWorkspace";
import type { NavPage, UploadMode } from "./types";

export type WorkbenchRoute = {
  page: NavPage;
  uploadMode?: UploadMode;
  taskId?: string;
};

const UPLOAD_MODES = new Set<UploadMode>(["batch", "reference", "prompt"]);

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
  if (section === "upload") {
    const mode = rawValue as UploadMode;
    return { page: "upload", ...(UPLOAD_MODES.has(mode) ? { uploadMode: mode } : {}) };
  }
  if (section === "infinite-canvas") return { page: "infinite-canvas" };
  if (section === "create") {
    const legacyMode = rawValue === "generate" ? "prompt" : rawValue;
    const mode = legacyMode as UploadMode;
    return { page: "upload", ...(UPLOAD_MODES.has(mode) ? { uploadMode: mode } : {}) };
  }
  return { page: "upload" };
}

function routeHash(route: WorkbenchRoute): string {
  if (route.page === "results") {
    return route.taskId ? `#/results/${encodeURIComponent(route.taskId)}` : "#/results";
  }
  if (route.page === "infinite-canvas") return "#/infinite-canvas";
  return route.uploadMode && route.uploadMode !== "batch"
    ? `#/upload/${route.uploadMode}`
    : "#/upload";
}

export function WorkbenchApp() {
  if (window.location.pathname === "/live" || window.location.pathname.startsWith("/live/")) {
    window.history.replaceState({}, "", "/");
  }
  const [api] = useState(() => new WorkbenchApi());
  return <AuthProvider api={api}><WorkbenchShell api={api} /></AuthProvider>;
}

function WorkbenchShell({ api }: { api: WorkbenchApi }) {
  const { logout } = useAuth();
  const [route, setRoute] = useState<WorkbenchRoute>(() => routeFromHash());

  const commitRoute = (next: WorkbenchRoute) => {
    setRoute(next);
    window.history.replaceState({}, "", `/${routeHash(next)}`);
  };

  useEffect(() => {
    const canonical = routeHash(routeFromHash());
    if (window.location.hash !== canonical) window.history.replaceState({}, "", `/${canonical}`);
    const syncHash = () => setRoute(routeFromHash());
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  const openTask = (taskId: string) => commitRoute({ page: "results", taskId });
  const canvasUrl = import.meta.env.VITE_INFINITE_CANVAS_URL || "https://canvas.changyicn.com/";

  return <div className={`workbench-shell two-page-shell${route.page === "infinite-canvas" ? " canvas-route" : ""}`}>
    <header className="v2-appbar compact-appbar">
      <nav className="primary-nav two-tab-nav" aria-label="主导航">
        <button type="button" aria-current={route.page === "upload" ? "page" : undefined} onClick={() => commitRoute({ page: "upload" })}>上传</button>
        <button type="button" aria-current={route.page === "results" ? "page" : undefined} onClick={() => commitRoute({ page: "results" })}>结果</button>
        <button type="button" aria-current={route.page === "infinite-canvas" ? "page" : undefined} onClick={() => commitRoute({ page: "infinite-canvas" })}>无限画布</button>
      </nav>
      <button className="quiet-action" type="button" onClick={() => void logout()}>退出登录</button>
    </header>
    <section className="workbench-frame">
      <main className="workbench-main" tabIndex={-1}>
        {route.page === "upload"
          ? <UploadWorkspace api={api} initialMode={route.uploadMode} onOpenTask={openTask} />
          : route.page === "results"
            ? <TaskCenter api={api} initialTaskId={route.taskId} onSelectTask={openTask} onViewResults={openTask} />
            : <InfiniteCanvasPage src={canvasUrl} api={api} />}
      </main>
    </section>
  </div>;
}