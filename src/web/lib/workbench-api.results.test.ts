import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApi, WorkbenchApiError } from "./workbench-api";

describe("WorkbenchApi live results", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(["all", "image", "sofa"] as const)("lists live %s results with cookies, limit, and abort signal", async (type) => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      groups: [{ id: "job-1", taskType: "sofa_pipeline", outputs: [] }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const signal = new AbortController().signal;

    await expect(new WorkbenchApi().listResults(type, 42, signal)).resolves.toEqual([
      { id: "job-1", taskType: "sofa_pipeline", outputs: [] },
    ]);

    expect(fetch).toHaveBeenCalledWith(`/api/results?type=${type}&limit=42`, {
      credentials: "same-origin",
      method: "GET",
      signal,
    });
  });

  it("reads a protected result blob with encoded ids, cookies, and abort signal", async () => {
    const image = new Blob(["png"], { type: "image/png" });
    vi.mocked(fetch).mockResolvedValue(new Response(image));
    const signal = new AbortController().signal;

    await expect(new WorkbenchApi().fetchResult("job 1", "step/1", signal)).resolves.toBeInstanceOf(Blob);

    expect(fetch).toHaveBeenCalledWith("/api/jobs/job%201/results/step%2F1", {
      credentials: "same-origin",
      method: "GET",
      signal,
    });
  });

  it("surfaces 401 and 410 result responses as stable typed errors", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: "SESSION_EXPIRED", message: "登录已过期" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: "RESULT_EXPIRED", message: "结果已过期" }), {
        status: 410,
        headers: { "Content-Type": "application/json" },
      }));
    const api = new WorkbenchApi();

    await expect(api.listResults("all")).rejects.toEqual(expect.objectContaining<Partial<WorkbenchApiError>>({
      status: 401,
      code: "SESSION_EXPIRED",
    }));
    await expect(api.fetchResult("job-1", "step-1")).rejects.toEqual(expect.objectContaining<Partial<WorkbenchApiError>>({
      status: 410,
      code: "RESULT_EXPIRED",
    }));
  });
});
