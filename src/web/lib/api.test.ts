import { afterEach, describe, expect, it, vi } from "vitest";
import { PipelineApi } from "./api";

describe("PipelineApi confirmation boundary", () => {
  afterEach(() => vi.restoreAllMocks());

  it("uploads inputs before confirming the job", async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      if (String(input).endsWith("/api/jobs")) return new Response(JSON.stringify({ id: "j1", status: "draft", sceneCount: 1, scenes: [{ id: "s1", sourceName: "001.png" }] }), { status: 201 });
      return new Response("{}", { status: 200 });
    });
    const api = new PipelineApi("owner");
    const job = await api.createJob(["001.png"], false);
    await api.upload(job.id, "main", "product", new Blob(["p"]));
    await api.upload(job.id, "scene", "s1", new Blob(["s"]));
    await api.confirm(job.id);
    expect(calls).toEqual([
      "POST /api/jobs",
      "PUT /api/jobs/j1/assets/main/product",
      "PUT /api/jobs/j1/assets/scene/s1",
      "POST /api/jobs/j1/confirm",
    ]);
  });
});


describe("PipelineApi role credentials", () => {
  afterEach(() => vi.restoreAllMocks());
  it("sends a permanent staff code with the device id", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ kind: "staff" }), { status: 200 }));
    await new PipelineApi("EMPLOYEE1", "", "staff", "device-1").session();
    expect(fetchMock).toHaveBeenCalledWith("/api/session", { headers: { "X-Staff-Code": "EMPLOYEE1", "X-Device-Id": "device-1" } });
  });
});
describe("PipelineApi image job API routes", () => {
  afterEach(() => vi.restoreAllMocks());

  it("loads models with bearer authentication", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ models: [{ id: "gpt-image-2" }] }), { status: 200 }));
    await expect(new PipelineApi("owner").loadImageModels()).resolves.toEqual(["gpt-image-2"]);
    expect(fetchMock).toHaveBeenCalledWith("/api/image-models", { headers: { Authorization: "Bearer owner" } });
  });

  it("creates the Task4 image-job shape with JSON and bearer authentication", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "j1", status: "draft", taskType: "image_reference_edit", references: [{ id: "r1", sourceName: "a.png", position: 0 }], outputs: [{ id: "s1", position: 0, outputName: "image-result-01.png", status: "pending" }] }), { status: 201 }));
    const input = { prompt: "edit", model: "gpt-image-2", ratio: "source", count: 4, references: ["a.png"] };
    await expect(new PipelineApi("owner").createImageJob(input)).resolves.toMatchObject({ id: "j1", outputs: [{ id: "s1", position: 0 }], references: [{ id: "r1", position: 0 }] });
    expect(fetchMock).toHaveBeenCalledWith("/api/image-jobs", { method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: JSON.stringify(input) });
  });

  it("retries one image output with bearer authentication", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "s1", status: "pending" }), { status: 200 }));
    await expect(new PipelineApi("owner").retryImageOutput("j1", "s1")).resolves.toMatchObject({ status: "pending" });
    expect(fetchMock).toHaveBeenCalledWith("/api/image-jobs/j1/steps/s1/retry", { method: "POST", headers: { Authorization: "Bearer owner" } });
  });

  it("uploads ordered reference IDs then confirms with bearer authentication", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => { calls.push([String(input), init]); return new Response(JSON.stringify({ id: "j1", status: "queued" }), { status: 200 }); });
    const api = new PipelineApi("owner");
    await api.uploadImageReference("j1", "r2", new File(["b"], "b.png", { type: "image/png" }));
    await api.uploadImageReference("j1", "r1", new File(["a"], "a.jpg", { type: "image/jpeg" }));
    await api.confirmImageJob("j1");
    expect(calls.map(([url, init]) => `${init?.method} ${url}`)).toEqual(["PUT /api/image-jobs/j1/references/r2", "PUT /api/image-jobs/j1/references/r1", "POST /api/image-jobs/j1/confirm"]);
    expect(calls.map(([, init]) => (init?.headers as Record<string,string>).Authorization)).toEqual(["Bearer owner", "Bearer owner", "Bearer owner"]);
  });
});
describe("PipelineApi image response validation", () => {
  afterEach(() => vi.restoreAllMocks());
  it("rejects non-2xx and malformed image responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("denied", { status: 401 })).mockResolvedValueOnce(new Response(JSON.stringify({ id: "j", references: "bad" }), { status: 201 }));
    const api = new PipelineApi("bad");
    await expect(api.loadImageModels()).rejects.toThrow("401");
    await expect(api.createImageJob({ prompt: "x", model: "gpt-image-2", ratio: "square", count: 1, references: [] })).rejects.toThrow("响应格式无效");
  });
});



describe("PipelineApi results library", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["all", "image", "sofa"] as const)("lists grouped %s results", async (type) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ groups: [{ id: "j1", taskType: "image_generation", createdAt: "2026-07-18T00:00:00Z", expiresAt: "2026-07-19T00:00:00Z", expired: false, status: "completed", outputs: [] }] }), { status: 200 }));
    await expect(new PipelineApi("owner").listResults(type)).resolves.toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(`/api/results?type=${type}&limit=60`, { headers: { Authorization: "Bearer owner" } });
  });

  it("rejects malformed grouped results", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ groups: "bad" }), { status: 200 }));
    await expect(new PipelineApi("owner").listResults("all")).rejects.toThrow("响应格式无效");
  });
});

