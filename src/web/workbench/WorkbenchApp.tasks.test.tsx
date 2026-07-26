import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApp } from "./WorkbenchApp";

const session = { kind: "admin", permissions: ["batch", "free", "results"] };
const tasks = [{
  id: "job-1", displayName: "线上批次", taskType: "sofa_pipeline", status: "completed",
  total: 5, succeeded: 5, failed: 0, pending: 0, claimed: 0, queuePosition: null,
  createdAt: "2026-07-25T01:00:00.000Z", updatedAt: "2026-07-25T02:00:00.000Z", expiresAt: null,
}];
const json = (value: unknown) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "Content-Type": "application/json" },
});

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/me")) return json(session);
    if (url.includes("/api/image-models")) return json({ models: ["gpt-image-2"] });
    if (url.includes("/api/tasks")) return json({ tasks });
    if (url.includes("/api/jobs/job-1")) return json({
      job: { id: "job-1", display_name: "线上批次", task_type: "sofa_pipeline", status: "completed" },
      steps: [],
    });
    return json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("WorkbenchApp legacy links in the two-page workflow", () => {
  it("maps an old task URL directly into the merged Results detail", async () => {
    window.history.replaceState({}, "", "/#/tasks/job-1");
    render(<WorkbenchApp />);

    expect(await screen.findByRole("heading", { name: "线上批次" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/results/job-1");
    expect(screen.getByRole("button", { name: "结果" })).toHaveAttribute("aria-current", "page");
  });

  it("selects a previous task and keeps its canonical Results hash", async () => {
    window.history.replaceState({}, "", "/#/results");
    render(<WorkbenchApp />);

    fireEvent.click(await screen.findByRole("button", { name: /线上批次/ }));
    expect(await screen.findByRole("heading", { name: "线上批次" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/results/job-1");
  });

  it("maps an old creation URL to the matching Upload mode", async () => {
    window.history.replaceState({}, "", "/#/create/reference");
    render(<WorkbenchApp />);

    const modes = await screen.findByRole("navigation", { name: "上传模式" });
    expect(within(modes).getByRole("button", { name: "单张改图" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(window.location.hash).toBe("#/upload/reference"));
  });

  it("treats malformed legacy task ids as Results without a selection", async () => {
    window.history.replaceState({}, "", "/#/tasks/%E0%A4%A");
    render(<WorkbenchApp />);

    expect(await screen.findByRole("heading", { name: "结果" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "选择一个任务" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/results");
  });

  it("survives a malformed task id received through hashchange", async () => {
    window.history.replaceState({}, "", "/#/results/job-1");
    render(<WorkbenchApp />);
    expect(await screen.findByRole("heading", { name: "线上批次" })).toBeInTheDocument();

    window.history.replaceState({}, "", "/#/tasks/%E0%A4%A");
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect(await screen.findByRole("heading", { name: "选择一个任务" })).toBeInTheDocument();
  });
});
