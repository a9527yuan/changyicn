import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApp } from "./WorkbenchApp";

const json = (value: unknown) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "Content-Type": "application/json" },
});

describe("WorkbenchApp result route", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/#/tasks/job-1");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/auth/me")) return json({ kind: "admin", permissions: ["batch", "free", "results"] });
      if (url.includes("/api/tasks")) return json({ tasks: [{
        id: "job-1", displayName: "真实完成任务", taskType: "sofa_pipeline", status: "completed",
        total: 1, succeeded: 1, failed: 0, pending: 0, claimed: 0, queuePosition: null,
        createdAt: "2026-07-25T01:00:00.000Z", updatedAt: "2026-07-25T02:00:00.000Z", expiresAt: "2026-07-26T01:00:00.000Z",
      }] });
      if (url.includes("/api/results")) return json({ groups: [{
        id: "job-1", taskType: "sofa_pipeline", status: "completed", createdAt: "2026-07-25T01:00:00.000Z",
        expiresAt: "2026-07-26T01:00:00.000Z", expired: false,
        outputs: [{ id: "step-1", position: 0, outputName: "server.png", status: "succeeded", expiresAt: "2026-07-26T01:00:00.000Z", expired: false, downloadable: true }],
      }] });
      if (url.includes("/api/jobs/job-1")) return json({
        job: { id: "job-1", display_name: "真实完成任务", task_type: "sofa_pipeline", status: "completed" },
        steps: [{ id: "step-1", scene_id: "scene-1", position: 0, source_name: "客厅.png", output_name: "server.png", kind: "replace", status: "succeeded", error: null }],
      });
      return json({});
    }));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("jumps from task center to the selected real result job in the hash", async () => {
    render(<WorkbenchApp />);
    fireEvent.click(await screen.findByRole("button", { name: "查看结果" }));

    expect(await screen.findByRole("group", { name: "结果任务 job-1" })).toHaveAttribute("open");
    expect(window.location.hash).toBe("#/results/job-1");
  });
});
