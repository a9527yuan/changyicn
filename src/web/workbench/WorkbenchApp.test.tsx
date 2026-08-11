import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApp, routeFromHash } from "./WorkbenchApp";
import mainSource from "../main.tsx?raw";
import apiSource from "../lib/workbench-api.ts?raw";
import authSource from "./AuthProvider.tsx?raw";
import appSource from "./WorkbenchApp.tsx?raw";

const adminSession = { kind: "admin", permissions: ["batch", "free", "results"] };
let currentSession = adminSession;
const json = (value: unknown) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "Content-Type": "application/json" },
});

describe("WorkbenchApp two-page shell", () => {
  beforeEach(() => {
    currentSession = adminSession;
    window.history.replaceState({}, "", "/");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/me")) return json(currentSession);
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
    expect(within(nav).getByRole("button", { name: "无限画布" })).toBeInTheDocument();
    expect(within(nav).getAllByRole("button")).toHaveLength(3);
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
    expect(routeFromHash("#/infinite-canvas")).toEqual({ page: "infinite-canvas" });
    expect(routeFromHash("#/infinite-canvas/ignored")).toEqual({ page: "infinite-canvas" });
    expect(routeFromHash("#/unknown")).toEqual({ page: "upload" });
  });

  it("opens Infinite Canvas inside the current workbench", async () => {
    render(<WorkbenchApp />);
    const nav = await screen.findByRole("navigation", { name: "主导航" });

    fireEvent.click(within(nav).getByRole("button", { name: "无限画布" }));

    expect(window.location.hash).toBe("#/infinite-canvas");
    expect(screen.getByRole("region", { name: "无限画布工作台" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "上传与创作" })).not.toBeInTheDocument();
  });

  it.each(["staff", "customer"] as const)(
    "keeps %s sessions out of an Infinite Canvas hash",
    async (kind) => {
      currentSession = {
        kind,
        permissions: kind === "staff" ? ["batch"] : ["results"],
      };
      window.history.replaceState({}, "", "/#/infinite-canvas");

      render(<WorkbenchApp />);

      await waitFor(() => {
        expect(document.querySelector(".primary-nav")).toBeInTheDocument();
      });
      const nav = document.querySelector(".primary-nav") as HTMLElement;
      expect(within(nav).getAllByRole("button")).toHaveLength(2);
      expect(document.querySelector(".infinite-canvas-host")).not.toBeInTheDocument();
      expect(document.querySelector("iframe")).not.toBeInTheDocument();
      await waitFor(() => {
        expect(document.querySelector(".upload-workspace")).toBeInTheDocument();
        expect(window.location.hash).toBe("#/upload");
      });
    },
  );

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
