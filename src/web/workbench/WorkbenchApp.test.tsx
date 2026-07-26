import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApp } from "./WorkbenchApp";
import mainSource from "../main.tsx?raw";
import apiSource from "../lib/workbench-api.ts?raw";
import authSource from "./AuthProvider.tsx?raw";
import appSource from "./WorkbenchApp.tsx?raw";

const session = { kind: "admin", permissions: ["batch", "free", "results"] };

function authenticated(): Response {
  return new Response(JSON.stringify(session), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("WorkbenchApp", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => authenticated()));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders the workbench as the single root application", async () => {
    render(<WorkbenchApp />);

    const nav = await screen.findByRole("navigation", { name: "主导航" });
    for (const label of ["首页", "批量洗图", "提示词生图", "任务中心", "结果库", "设置"]) {
      expect(within(nav).getByRole("button", { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "首页" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("heading", { name: "工作台总览" })).toBeInTheDocument();
  });

  it("uses the horizontal V2 shell and opens a new independent batch composer", async () => {
    render(<WorkbenchApp />);

    await screen.findByRole("navigation", { name: "主导航" });
    expect(screen.queryByText("CREATIVE WORKBENCH")).not.toBeInTheDocument();
    expect(document.querySelector(".workbench-sidebar")).not.toBeInTheDocument();
    expect(document.querySelector(".v2-appbar")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "继续上传下一批" }));

    expect(screen.getByRole("dialog", { name: "继续上传下一批" })).toBeInTheDocument();
    expect(screen.getByText("当前任务继续在后台运行，已有结果不会消失。")).toBeInTheDocument();
    expect(screen.getByLabelText("选择主产品图片")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭继续上传" }));
    expect(screen.queryByRole("dialog", { name: "继续上传下一批" })).not.toBeInTheDocument();
  });

  it("switches between legal pages and exposes both creation entries", async () => {
    render(<WorkbenchApp />);
    const nav = await screen.findByRole("navigation", { name: "主导航" });

    fireEvent.click(within(nav).getByRole("button", { name: "批量洗图" }));
    expect(screen.getByRole("heading", { name: "创作中心" })).toBeInTheDocument();
    expect(screen.getAllByText("批量洗图").length).toBeGreaterThan(0);
    expect(screen.getAllByText("提示词生图").length).toBeGreaterThan(0);
    expect(window.location.hash).toBe("#/create/batch");

    fireEvent.click(within(nav).getByRole("button", { name: "任务中心" }));
    expect(screen.getByRole("heading", { name: "任务中心" })).toBeInTheDocument();
    expect(await screen.findByText("暂无任务")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "任务中心" })).toHaveAttribute("aria-current", "page");
  });

  it("restores a legal page from the hash", async () => {
    window.history.replaceState({}, "", "/#/results");

    render(<WorkbenchApp />);

    expect(await screen.findByRole("heading", { name: "结果库" })).toBeInTheDocument();
    expect(await screen.findByText("暂无结果")).toBeInTheDocument();
  });

  it("normalizes /live to root and renders the same workbench", async () => {
    window.history.replaceState({}, "", "/live");

    render(<WorkbenchApp />);

    expect(await screen.findByRole("navigation", { name: "主导航" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
    expect(window.location.hash).toBe("");
  });

  it("contains no legacy role login, preview, or demo copy", async () => {
    render(<WorkbenchApp />);
    await screen.findByRole("navigation", { name: "主导航" });

    for (const text of ["进入图像工作台", "内部员工", "临时用户", "预览版本", "模拟开始", "近景图"]) {
      expect(screen.queryByText(text)).not.toBeInTheDocument();
    }
  });

  it("keeps the main entry exclusive and new sources free of credential persistence", () => {
    const sources = [apiSource, authSource, appSource].join("\n");

    expect(mainSource).toContain('import { WorkbenchApp } from "./workbench/WorkbenchApp"');
    expect(mainSource).not.toMatch(/LiveWorkbench|from ["']\.\/App["']|legacy/);
    expect(sources).not.toMatch(
      /changyi-preview-session|localStorage\.setItem|sessionStorage\.setItem|indexedDB|模拟开始|预览版本|近景图|close/i,
    );
  });

  it("keeps all web production sources free of legacy credentials and role login copy", () => {
    const modules = import.meta.glob("../**/*.{ts,tsx}", {
      eager: true,
      import: "default",
      query: "?raw",
    }) as Record<string, string>;
    const productionSources = Object.entries(modules)
      .filter(([file]) => !file.includes(".test."))
      .map(([, source]) => source)
      .join("\n");

    expect(productionSources).not.toContain("changyi-live-credential");
    expect(productionSources).not.toMatch(/localStorage\.setItem\s*\([^)]*(credential|password)/is);
    expect(productionSources).not.toMatch(/管理员登录|>\s*(内部员工|临时用户)\s*<\/button>/);
  });
  it("opens the real service settings instead of a placeholder", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/auth/me")) return authenticated();
      if (url.includes("/api/tasks")) return new Response(JSON.stringify({ tasks: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.includes("/api/bridge/status")) return new Response(JSON.stringify({ online: false, lastHeartbeat: null, models: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.includes("/api/image-models")) return new Response(JSON.stringify({ models: ["gpt-image-2"] }), { status: 200, headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    render(<WorkbenchApp />);
    await screen.findByRole("navigation", { name: "主导航" });

    fireEvent.click(screen.getByRole("button", { name: "设置" }));

    expect(await screen.findByRole("heading", { name: "服务与本地数据" })).toBeInTheDocument();
    expect(await screen.findByText("gpt-image-2")).toBeInTheDocument();
    expect(screen.queryByText("设置正在接入")).not.toBeInTheDocument();
    expect(window.location.hash).toBe("#/settings");
  });
  it("routes the dashboard batch shortcut into WashStudio and switches creation subtabs", async () => {
    render(<WorkbenchApp />);
    await screen.findByRole("heading", { name: "工作台总览" });

    fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: /批量洗图/ }));

    expect(await screen.findByLabelText("选择主产品图片")).toBeInTheDocument();
    expect(window.location.hash).toBe("#/create/batch");
    expect(within(screen.getByRole("navigation", { name: "创作子导航" })).getByRole("button", { name: "批量洗图" })).toHaveAttribute("aria-current", "page");

    fireEvent.click(within(screen.getByRole("navigation", { name: "创作子导航" })).getByRole("button", { name: "提示词创作" }));
    expect(window.location.hash).toBe("#/create/generate");
    expect(screen.getByRole("heading", { name: "提示词创作" })).toBeInTheDocument();
  });

  it("opens GenerateStudio directly from the canonical generate hash", async () => {
    window.history.replaceState({}, "", "/#/create/generate");

    render(<WorkbenchApp />);

    expect(await screen.findByRole("heading", { name: "提示词创作" })).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "创作子导航" })).getByRole("button", { name: "批量洗图" })).not.toHaveAttribute("aria-current", "page");
    expect(within(screen.getByRole("navigation", { name: "创作子导航" })).getByRole("button", { name: "提示词创作" })).toHaveAttribute("aria-current", "page");
    expect(window.location.hash).toBe("#/create/generate");
  });
});