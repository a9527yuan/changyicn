import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApi } from "./workbench-api";

describe("WorkbenchApi live task operations", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("lists owner tasks with strict filters and an abort signal", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      tasks: [{
        id: "j1",
        averageSeconds: 420,
        claimedOutputNames: ["客厅A_01_正面.png", "客厅B_00_替换基础图.png"],
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const signal = new AbortController().signal;
    await expect(new WorkbenchApi().listTasks({ status: "running", type: "sofa_pipeline", limit: 25 }, signal)).resolves.toEqual([{
      id: "j1",
      averageSeconds: 420,
      claimedOutputNames: ["客厅A_01_正面.png", "客厅B_00_替换基础图.png"],
    }]);
    expect(fetch).toHaveBeenCalledWith("/api/tasks?status=running&type=sofa_pipeline&limit=25", { credentials: "same-origin", method: "GET", signal });
  });

  it("normalizes malformed task throughput summaries at the API boundary", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      tasks: [
        { id: "negative", averageSeconds: -1, claimedOutputNames: ["a.png", 7, "b.png", "c.png"] },
        { id: "invalid", averageSeconds: "420", claimedOutputNames: "not-an-array" },
        { id: "missing" },
      ],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    await expect(new WorkbenchApi().listTasks()).resolves.toEqual([
      { id: "negative", averageSeconds: null, claimedOutputNames: ["a.png", "b.png"] },
      { id: "invalid", averageSeconds: null, claimedOutputNames: [] },
      { id: "missing", averageSeconds: null, claimedOutputNames: [] },
    ]);
  });
  it("skips invalid task envelopes and rows without throwing", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response("null", { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ tasks: null }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tasks: [null, 7, "x", { id: "valid", averageSeconds: 12, claimedOutputNames: ["one.png"] }],
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const api = new WorkbenchApi();

    await expect(api.listTasks()).resolves.toEqual([]);
    await expect(api.listTasks()).resolves.toEqual([]);
    await expect(api.listTasks()).resolves.toEqual([
      { id: "valid", averageSeconds: 12, claimedOutputNames: ["one.png"] },
    ]);
  });
  it("requests enough tasks to restore the full 355-item history by default", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ tasks: [] }), { status: 200, headers: { "Content-Type": "application/json" } }));

    await new WorkbenchApi().listTasks();

    expect(fetch).toHaveBeenCalledWith("/api/tasks?status=all&type=all&limit=500", { credentials: "same-origin", method: "GET", signal: undefined });
  });
  it("normalizes task detail and reuses the real control and retry routes", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ job: { id: "j1", display_name: "批次", created_at: "2026-07-24T08:00:00.000Z", task_type: "sofa_pipeline", status: "running" }, steps: [{ id: "s1", output_name: "front.png", kind: "front", status: "failed", error: "bad" }] }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockImplementation(async () => new Response(JSON.stringify({ status: "ok" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const api = new WorkbenchApi();
    await expect(api.getTask("j1")).resolves.toEqual({ id: "j1", displayName: "批次", createdAt: "2026-07-24T08:00:00.000Z", taskType: "sofa_pipeline", status: "running", steps: [{ id: "s1", outputName: "front.png", kind: "front", status: "failed", error: "bad" }] });
    await api.controlJob("j1", "pause");
    await api.retryStep("j1", "s1", "sofa_pipeline");
    await api.retryStep("image 1", "step/1", "image_generation");
    expect(vi.mocked(fetch).mock.calls.slice(1).map(([url]) => url)).toEqual([
      "/api/jobs/j1/pause", "/api/jobs/j1/steps/s1/retry", "/api/image-jobs/image%201/steps/step%2F1/retry",
    ]);
  });
});
