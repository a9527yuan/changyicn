import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApp, routeFromHash } from "./WorkbenchApp";
import mainSource from "../main.tsx?raw";
import apiSource from "../lib/workbench-api.ts?raw";
import authSource from "./AuthProvider.tsx?raw";
import appSource from "./WorkbenchApp.tsx?raw";

const session = { kind: "admin", permissions: ["batch", "free", "results"] };
const json = (value: unknown) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "Content-Type": "application/json" },
});

describe("WorkbenchApp two-page shell", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/me")) return json(session);
      if (url.includes("/api/image-models")) return json({ models: ["gpt-image-2"] });
      if (url.includes("/api/tasks")) return json({ tasks: [] });
      return json({});
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders only Upload and Results as top-level destinations", async () => {
    render(<WorkbenchApp />);

    const nav = await screen.findByRole("navigation", { name: "主导航" });
    expect(within(nav).getByRole("button", { name: "上传" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("button", { name: "结果" })).toBeInTheDocument();
    expect(within(nav).getAllByRole("button")).toHaveLength(2);
    for (const removed of ["首页", "生成", "任务中心", "结果库", "设置", "继续上传下一批"]) {
      expect(screen.queryByText(removed)).not.toBeInTheDocument();
    }
    expect(await screen.findByRole("heading", { name: "上传与创作" })).toBeInTheDocument();
    expect(document.querySelector(".two-tab-nav")).toBeInTheDocument();
  });

  it("switches to the merged results page and keeps a canonical hash", async () => {
    render(<WorkbenchApp />);
    const nav = await screen.findByRole("navigation", { name: "主导航" });

    fireEvent.click(within(nav).getByRole("button", { name: "结果" }));

    expect(within(nav).getByRole("button", { name: "结果" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText("暂无任务")).toBeInTheDocument();
    expect(window.location.hash).toBe("#/results");
  });

  it("maps old and new hashes into the two-page route", () => {
    expect(routeFromHash("#/home")).toEqual({ page: "upload" });
    expect(routeFromHash("#/create/reference")).toEqual({ page: "upload", uploadMode: "reference" });
    expect(routeFromHash("#/create/generate")).toEqual({ page: "upload", uploadMode: "prompt" });
    expect(routeFromHash("#/tasks/job-1")).toEqual({ page: "results", taskId: "job-1" });
    expect(routeFromHash("#/results/job%2F1")).toEqual({ page: "results", taskId: "job/1" });
    expect(routeFromHash("#/unknown")).toEqual({ page: "upload" });
  });

  it("restores legacy task URLs inside Results", async () => {
    window.history.replaceState({}, "", "/#/tasks/%E0%A4%A");
    render(<WorkbenchApp />);

    const nav = await screen.findByRole("navigation", { name: "主导航" });
    expect(within(nav).getByRole("button", { name: "结果" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText("暂无任务")).toBeInTheDocument();
  });

  it("normalizes /live to the new upload root", async () => {
    window.history.replaceState({}, "", "/live");
    render(<WorkbenchApp />);

    expect(await screen.findByRole("navigation", { name: "主导航" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
    expect(window.location.hash).toBe("#/upload");
  });

  it("keeps the main entry exclusive and credential persistence out of browser storage", () => {
    const sources = [apiSource, authSource, appSource].join("\n");

    expect(mainSource).toContain('import { WorkbenchApp } from "./workbench/WorkbenchApp"');
    expect(mainSource).not.toMatch(/LiveWorkbench|from ["']\.\/App["']|legacy/);
    expect(sources).not.toMatch(/localStorage\.setItem|sessionStorage\.setItem/);
  });

});
