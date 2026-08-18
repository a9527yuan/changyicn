import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApi } from "./workbench-api";

afterEach(() => vi.restoreAllMocks());

describe("watermark workbench API", () => {
  it("creates, uploads, and confirms a watermark job through authenticated routes", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "job-1", status: "draft", taskType: "watermark_removal", sources: [{ id: "scene-1", position: 0, sourceName: "a.jpg", outputName: "a.jpg" }] }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ uploaded: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "job-1", status: "queued" }), { status: 200 }));
    const api = new WorkbenchApi();
    const created = await api.createWatermarkJob({ displayName: "自动去水印", sources: [{ name: "a.jpg", type: "image/jpeg", width: 100, height: 200 }] });
    await api.uploadWatermarkSource(created.id, created.sources[0].id, new Blob(["jpg"], { type: "image/jpeg" }));
    await api.confirmWatermarkJob(created.id);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/watermark-jobs",
      "/api/watermark-jobs/job-1/sources/scene-1",
      "/api/watermark-jobs/job-1/confirm",
    ]);
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string,string>)["X-Changyi-Request"]).toBe("workbench");
  });
});
