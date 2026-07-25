import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApp } from "./WorkbenchApp";

const session = { kind: "admin", permissions: ["batch", "free", "results"] };
const tasks = [{ id: "job-1", displayName: "线上批次", taskType: "sofa_pipeline", status: "completed", total: 5, succeeded: 5, failed: 0, pending: 0, claimed: 0, queuePosition: null, createdAt: "2026-07-25T01:00:00.000Z", updatedAt: "2026-07-25T02:00:00.000Z", expiresAt: null }];
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/me")) return json(session);
    if (url.includes("/api/tasks")) return json({ tasks });
    if (url.includes("/api/jobs/job-1")) return json({ job: { id: "job-1", display_name: "线上批次", task_type: "sofa_pipeline", status: "completed" }, steps: [] });
    return json({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("WorkbenchApp live dashboard and task navigation", () => {
  it("opens a live recent task, preserves its hash, and connects View Results", async () => {
    render(<WorkbenchApp />);
    fireEvent.click(await screen.findByRole("button", { name: /线上批次/ }));
    expect(await screen.findByRole("heading", { name: "线上批次" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/tasks/job-1");
    fireEvent.click(screen.getByRole("button", { name: "查看结果" }));
    expect(await screen.findByRole("heading", { name: "结果库" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/results/job-1");
  });

  it("restores the selected task and routes dashboard shortcuts to a creation sub-mode", async () => {
    window.history.replaceState({}, "", "/#/tasks/job-1");
    const first = render(<WorkbenchApp />);
    expect(await screen.findByRole("heading", { name: "线上批次" })).toBeInTheDocument();
    first.unmount();
    window.history.replaceState({}, "", "/");
    render(<WorkbenchApp />);
    fireEvent.click(await screen.findByRole("button", { name: /批量洗图/ }));
    await waitFor(() => expect(window.location.hash).toBe("#/create/batch"));
    expect(screen.getByLabelText("选择主产品图片")).toBeInTheDocument();
  });
  it("treats a malformed encoded task id as the task center without a selection", async () => {
    window.history.replaceState({}, "", "/#/tasks/%E0%A4%A");
    render(<WorkbenchApp />);
    expect(await screen.findByRole("heading", { name: "任务中心" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "选择一个任务" })).toBeInTheDocument();
  });

  it("survives a malformed task id received through hashchange", async () => {
    window.history.replaceState({}, "", "/#/tasks/job-1");
    render(<WorkbenchApp />);
    expect(await screen.findByRole("heading", { name: "线上批次" })).toBeInTheDocument();
    window.history.replaceState({}, "", "/#/tasks/%E0%A4%A");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(await screen.findByRole("heading", { name: "选择一个任务" })).toBeInTheDocument();
  });
});
