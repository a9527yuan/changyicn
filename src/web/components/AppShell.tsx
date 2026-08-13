import type { ChangeEvent, ReactNode } from "react";

export type Workspace = "home" | "sofa" | "image" | "results" | "admin" | "codes";
export type BridgeState = "waiting" | "checking" | "online" | "offline";

type AppShellProps = {
  workspace: Workspace;
  onWorkspaceChange: (workspace: Workspace) => void;
  children: ReactNode;
  bridgeState?: BridgeState;
  onAccessCodeChange?: (accessCode: string) => void;
  isAdmin?: boolean;
};

const NAV_ITEMS: Array<{ workspace: Workspace; label: string; tone: "teal" | "violet" | "navy" }> = [
  { workspace: "sofa", label: "场景批量工作台", tone: "teal" },
  { workspace: "image", label: "自由生图工作台", tone: "violet" },
  { workspace: "results", label: "结果库", tone: "navy" },
  { workspace: "admin", label: "任务总览", tone: "teal" },
  { workspace: "codes", label: "临时访问码", tone: "violet" },
];

const BRIDGE_COPY: Record<BridgeState, string> = {
  waiting: "本地桥接待验证",
  checking: "本地桥接正在检查",
  online: "本地桥接已连接",
  offline: "本地桥接未连接",
};

const WORKSPACE_COPY: Record<Workspace, { title: string; note: string }> = {
  home: { title: "图像生产工作台", note: "选择一个工作区开始任务" },
  sofa: { title: "场景批量工作台", note: "严格保持主产品，按场景顺序批量输出" },
  image: { title: "自由生图工作台", note: "组合提示词与多张参考图，生成当前轮次结果" },
  results: { title: "结果库", note: "查看最近 24 小时内的任务与输出" },
  admin: { title: "任务总览", note: "查看全部任务、队列、桥接状态与异常" },
  codes: { title: "临时访问码", note: "创建客户访问码并管理有效期与任务归属" },
};

export function AppShell({ workspace, onWorkspaceChange, children, bridgeState = "waiting", onAccessCodeChange, isAdmin = false }: AppShellProps) {
  const captureAccessCode = (event: ChangeEvent<HTMLDivElement>) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && (target.id === "access-code" || target.id === "image-access-code")) onAccessCodeChange?.(target.value);
  };
  const copy = WORKSPACE_COPY[workspace];

  return <div className="app-shell" onChangeCapture={captureAccessCode}>
    <aside className="app-sidebar">
      <nav className="primary-nav" aria-label="工作区导航">
        {NAV_ITEMS.filter((item)=>isAdmin||!(["admin","codes"] as Workspace[]).includes(item.workspace)).map((item) => <button key={item.workspace} type="button" data-tone={item.tone} aria-current={workspace === item.workspace ? "page" : undefined} onClick={() => onWorkspaceChange(item.workspace)}>
          <i aria-hidden="true" /><span>{item.label}</span>
        </button>)}
      </nav>
      <div className="sidebar-spacer" />
    </aside>
    <section className="app-frame">
      <header className="app-topbar"><div><h1>{copy.title}</h1><p>{copy.note}</p></div><span className="topbar-retention">24H 临时存储</span></header>
      <main className="app-main">{children}</main>
    </section>
    <div className="desktop-only-guard" role="note"><b>请使用桌面浏览器</b><span>此工作台需要至少 1180px 的可用宽度。</span></div>
  </div>;
}
